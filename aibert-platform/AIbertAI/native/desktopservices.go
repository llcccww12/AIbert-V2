package main

import (
	"bytes"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"strconv"
	"strings"
	"unicode/utf8"
)

func desktopServiceResult(resp *http.Response, err error) (json.RawMessage, string) {
	if err != nil {
		return nil, "unavailable"
	}
	defer resp.Body.Close()
	var data json.RawMessage
	if json.NewDecoder(io.LimitReader(resp.Body, 2<<20)).Decode(&data) != nil {
		return nil, "unavailable"
	}
	if resp.StatusCode < 300 {
		return data, ""
	}
	var failure struct{ Error struct{ Code string } }
	if json.Unmarshal(data, &failure) == nil && knowledgeErrorCode.MatchString(failure.Error.Code) {
		return nil, failure.Error.Code
	}
	return nil, "unavailable"
}

const desktopFeedbackRoute = "/_aibertai/feedback"
const maxFeedbackImageBytes = 5 << 20
const maxFeedbackJSON = 21 << 20

func (h *relaySessionHost) serveDesktopFeedback(w http.ResponseWriter, r *http.Request) {
	token := strings.TrimPrefix(h.local.protocol, "monkeyai.token.")
	if r.Method != http.MethodPost || r.Host != h.local.address || len(r.Header.Values("Origin")) != 0 ||
		subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte("Bearer "+token)) != 1 {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	encoder := json.NewEncoder(w)
	var input struct {
		Category, Content, IdempotencyKey string
		Rating                            int
		Images                            []string
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxFeedbackJSON))
	if decoder.Decode(&input) != nil || decoder.Decode(new(any)) != io.EOF ||
		len(input.Images) > 3 || utf8.RuneCountInString(input.Content) > 5000 ||
		input.Rating < 0 || input.Rating > 5 || len(input.IdempotencyKey) > 128 ||
		strings.TrimSpace(input.Content) == "" && len(input.Images) == 0 {
		_ = encoder.Encode(map[string]string{"error": "invalid_request"})
		return
	}
	auth, err := h.live.authorization(r.Context())
	if err != nil {
		_ = encoder.Encode(map[string]string{"error": "unauthorized"})
		return
	}
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	fields := map[string]string{"category": input.Category, "content": input.Content, "platform": "desktop", "client_version": h.local.clientVersion}
	if input.Rating != 0 {
		fields["rating"] = strconv.Itoa(input.Rating)
	}
	for key, value := range fields {
		_ = form.WriteField(key, value)
	}
	for index, image := range input.Images {
		header, content, ok := strings.Cut(image, ",")
		extension := map[string]string{"data:image/png;base64": "png", "data:image/jpeg;base64": "jpeg", "data:image/webp;base64": "webp"}[header]
		if !ok || extension == "" || len(content) > base64.StdEncoding.EncodedLen(maxFeedbackImageBytes) {
			_ = encoder.Encode(map[string]string{"error": "invalid_images"})
			return
		}
		data, err := base64.StdEncoding.DecodeString(content)
		if err != nil || len(data) == 0 || len(data) > maxFeedbackImageBytes {
			_ = encoder.Encode(map[string]string{"error": "invalid_images"})
			return
		}
		part, _ := form.CreateFormFile("images", strconv.Itoa(index+1)+"."+extension)
		_, _ = part.Write(data)
	}
	_ = form.Close()
	headers := http.Header{}
	if input.IdempotencyKey != "" {
		headers.Set("Idempotency-Key", input.IdempotencyKey)
	}
	resp, err := h.live.client.requestWithHeaders(r.Context(), http.MethodPost, "/api/v1/feedback", auth.Access, "", "",
		form.FormDataContentType(), &body, headers, 400, 401, 403, 409, 413, 422, 429, 500, 503)
	data, code := desktopServiceResult(resp, err)
	if code != "" {
		_ = encoder.Encode(map[string]string{"error": code})
		return
	}
	_ = encoder.Encode(map[string]any{"data": data})
}
