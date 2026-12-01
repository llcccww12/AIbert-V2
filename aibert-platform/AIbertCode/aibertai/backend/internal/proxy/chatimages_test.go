package proxy

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

const chatWithInspection = `{"model":"gpt-5","messages":[
  {"role":"user","content":[{"type":"text","text":"Compare these references"},
    {"type":"image_url","image_url":{"url":"ref-one"}},
    {"type":"image_url","image_url":{"url":"ref-two"}},
    {"type":"image_url","image_url":{"url":"ref-three"}},
    {"type":"image_url","image_url":{"url":"ref-four"}}]},
  {"role":"assistant","tool_calls":[{"id":"read-image","type":"function","function":{"name":"read_image","arguments":"{}"}}]},
  {"role":"tool","tool_call_id":"read-image","content":"Generated file: image.png"},
  {"role":"user","content":[{"type":"text","text":"Attached image(s) from tool result:"},
    {"type":"image_url","image_url":{"url":"inspection"}}]}
]}`

type imageLimitBilling struct{ request BillingRequest }

func (b *imageLimitBilling) Begin(_ context.Context, _ Target, request BillingRequest) (Reservation, error) {
	b.request = request
	return Reservation{ID: "chat-with-inspection"}, nil
}

func (*imageLimitBilling) Start(context.Context, string) error        { return nil }
func (*imageLimitBilling) Finish(context.Context, string, Call) error { return nil }

func TestProxyLimitsDesktopChatImagesBeforeFirstDispatch(t *testing.T) {
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		calls.Add(1)
		raw, err := io.ReadAll(req.Body)
		if err != nil {
			t.Error(err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		body := string(raw)
		if strings.Count(body, `"type":"image_url"`) != 4 || strings.Contains(body, "ref-one") {
			t.Error("oldest reference was not removed")
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		for _, want := range []string{"ref-two", "ref-three", "ref-four", "inspection", "Compare these references", "Generated file: image.png", `"tool_call_id":"read-image"`, `"model":"gpt-5"`} {
			if !strings.Contains(body, want) {
				t.Errorf("request lost %q", want)
			}
		}
		_, _ = io.WriteString(w, `{"id":"chat_after_inspection","choices":[],"usage":{"prompt_tokens":11,"completion_tokens":7}}`)
	}))
	t.Cleanup(upstream.Close)
	billing := &imageLimitBilling{}
	p := NewProxy(ResolverFunc(func(context.Context, string, string) (Target, error) {
		target := testTarget(upstream.URL)
		target.MaxChatInputImages = 4
		return target, nil
	}), discardLogger()).WithBilling(billing)
	r := httptest.NewRequest(http.MethodPost, "/v1/chat/completions", strings.NewReader(chatWithInspection))
	r.Header.Set("Authorization", "Bearer runtime-secret")
	r.Header.Set("X-Aibertai-DSH-Stream", "1")
	r.Header.Set("Idempotency-Key", "same-chat-invocation")
	w := httptest.NewRecorder()
	p.ServeHTTP(w, r)
	if w.Code != http.StatusOK || calls.Load() != 1 {
		t.Fatalf("status = %d, upstream calls = %d", w.Code, calls.Load())
	}
	if string(billing.request.Body) != chatWithInspection || billing.request.IdempotencyKey != "same-chat-invocation" {
		t.Fatal("original body or invocation ID was lost from billing")
	}
}

func TestLimitChatImagesLeavesRequestsAtLimitUnchanged(t *testing.T) {
	if got := string(limitChatImages([]byte(chatWithInspection), 5)); got != chatWithInspection {
		t.Fatal("request at the image limit was changed")
	}
	const allOld = `{"messages":[{"role":"user","content":[{"type":"image_url","image_url":{"url":"old-image"}}]},{"role":"user","content":[{"type":"image_url","image_url":{"url":"new-image"}}]}]}`
	got := string(limitChatImages([]byte(allOld), 1))
	if strings.Contains(got, "old-image") || !strings.Contains(got, "Older images omitted") || !strings.Contains(got, "new-image") {
		t.Fatalf("received %s", got)
	}
}
