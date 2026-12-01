package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestDesktopFeedbackUploadsAndChecksCaller(t *testing.T) {
	const address = "127.0.0.1:12345"
	image := bytes.Repeat([]byte{42}, 96<<10)
	calls := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if r.URL.Path != "/api/v1/feedback" || r.Method != http.MethodPost || r.Header.Get("Idempotency-Key") != "desktop-feedback-fixture" ||
			r.Header.Get("Authorization") != "Bearer account" || r.FormValue("content") != "fixture" ||
			r.FormValue("rating") != "5" || r.FormValue("platform") != "desktop" || r.FormValue("client_version") != "fixture-version" {
			t.Error("incorrect feedback transport")
		}
		file, _, err := r.FormFile("images")
		if err != nil {
			t.Error(err)
		} else {
			defer file.Close()
			data, _ := io.ReadAll(file)
			if !bytes.Equal(data, image) {
				t.Error("attachment bytes changed")
			}
		}
		w.WriteHeader(http.StatusCreated)
		_, _ = w.Write([]byte(`{"id":"receipt"}`))
	}))
	defer server.Close()
	h := &relaySessionHost{live: &acpLive{client: &client{server.URL, server.Client()}, auth: authorization{Access: "account"}},
		local: &desktopRuntimeAccess{address: address, protocol: "monkeyai.token.localfixture", clientVersion: "fixture-version"}}
	body, _ := json.Marshal(map[string]any{"category": "bug", "content": "fixture", "rating": 5, "idempotencyKey": "desktop-feedback-fixture",
		"images": []string{"data:image/png;base64," + base64.StdEncoding.EncodeToString(image)}})
	for _, test := range []struct {
		origin, token string
		status        int
	}{
		{"", "bad", 404}, {"https://other.example", "localfixture", 404}, {"", "localfixture", 200},
	} {
		req := httptest.NewRequest(http.MethodPost, "http://"+address+desktopFeedbackRoute, bytes.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+test.token)
		if test.origin != "" {
			req.Header.Set("Origin", test.origin)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != test.status || test.status == 200 && !strings.Contains(w.Body.String(), "receipt") {
			t.Fatalf("wrong feedback result %d %s", w.Code, w.Body.String())
		}
	}
	if calls != 1 {
		t.Fatalf("unexpected backend submissions: %d", calls)
	}
}
