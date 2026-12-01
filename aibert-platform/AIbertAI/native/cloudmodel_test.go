package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestCloudSessionUsesFreshModelKeyForEachTurn(t *testing.T) {
	const sessionID = "c1bd985c-9f71-4b85-937a-c41b1b104d38"
	const selected = "c3bd985c-9f71-4b85-937a-c41b1b104d38"
	var issued, called, retired int
	var previousKeyID, activeKey string
	gateway := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/api/v1/models":
			fmt.Fprintf(w, `{"models":[{"id":%q,"kind":"text","protocol":"openai_chat_completions"}],"total_count":1}`, selected)
		case r.Method == http.MethodPost && r.URL.Path == "/api/v1/api-keys":
			if r.Header.Get("Authorization") != "Bearer cloud-account" || activeKey != "" {
				t.Error("expected the cloud account and no outstanding invocation key")
			}
			issued++
			previousKeyID = fmt.Sprintf("44886aa0-0345-4289-9ad8-%012d", issued)
			activeKey = fmt.Sprintf("cloud-key-%d", issued)
			fmt.Fprintf(w, `{"id":%q,"api_key":%q}`, previousKeyID, activeKey)
		case r.URL.Path == "/v1/chat/completions":
			if activeKey == "" || r.Header.Get("Authorization") != "Bearer "+activeKey {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			if r.Header.Get("X-MAI-Session-ID") != sessionID {
				t.Error("model request did not keep the original session")
			}
			var request struct{ Messages []toolConversationMessage }
			if err := json.NewDecoder(r.Body).Decode(&request); err != nil || (called > 0 && len(request.Messages) < 3) {
				t.Error("follow-up did not carry the conversation history")
			}
			called++
			fmt.Fprint(w, `{"choices":[{"finish_reason":"stop","message":{"content":"cloud reply"}}]}`)
		case r.Method == http.MethodDelete && r.URL.Path == "/api/v1/api-keys/"+previousKeyID:
			if r.Header.Get("Authorization") != "Bearer cloud-account" || activeKey == "" {
				t.Error("expected to retire the active cloud invocation key")
			}
			retired++
			activeKey = ""
			w.WriteHeader(http.StatusNoContent)
		default:
			t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
			http.NotFound(w, r)
		}
	})
	httpClient := &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		w := httptest.NewRecorder()
		gateway.ServeHTTP(w, r)
		return w.Result(), nil
	})}
	host := &relaySessionHost{live: &acpLive{
		client: &client{server: "http://fixture.invalid", http: httpClient}, auth: authorization{Access: "cloud-account"},
		cloudWorkspace: "/workspace", key: "expired-connection-key",
	}}
	session := acpSession{ID: sessionID}
	request := httptest.NewRequest(http.MethodGet, "http://fixture.invalid/acp", nil)
	for _, prompt := range []string{"First question after the connection key expired", "Continue the same session"} {
		turn := acpTurn{Model: selected, Prompt: prompt, Acked: true}
		if err := host.runACPModelTurn(t.Context(), nil, request, session, &turn, nil); err != nil || turn.Answer != "cloud reply" {
			t.Fatalf("cloud turn: answer %q, error %v", turn.Answer, err)
		}
		session.Turns = append(session.Turns, turn)
	}
	if issued != 2 || called != 2 || retired != 2 {
		t.Fatalf("expected one fresh, retired key per turn: issued=%d called=%d retired=%d", issued, called, retired)
	}
}
