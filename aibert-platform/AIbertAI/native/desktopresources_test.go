package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

func TestPrivateDesktopResources(t *testing.T) {
	const selected = "c1bd985c-9f71-4b85-937a-c41b1b104d38"
	const other = "c2bd985c-9f71-4b85-937a-c41b1b104d38"
	const sessionID = "c3bd985c-9f71-4b85-937a-c41b1b104d38"
	const userID = "c4bd985c-9f71-4b85-937a-c41b1b104d38"
	saved := false
	deleted := false
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer account" {
			t.Error("resource call must use account authorization")
		}
		var body string
		switch r.Method + " " + r.URL.Path {
		case "GET /api/v1/models":
			body = `{"models":[{"id":"` + selected + `","protocol":"openai_chat_completions","kind":"text"},` +
				`{"id":"` + other + `","display_name":"My model","kind":"text","protocol":"openai_responses","ownership_type":"user","user":{"id":"` + userID + `"}}],"total_count":2}`
		case "PUT /api/v1/models/" + other:
			var input struct {
				ModelID string `json:"model_id"`
			}
			if err := json.NewDecoder(r.Body).Decode(&input); err != nil || input.ModelID != "personal" {
				t.Error("model input was not forwarded")
			}
			saved = true
			body = `{}`
		case "GET /api/v1/skills":
			body = `{"skills":[{"id":"` + other + `","name":"Uploaded skill","ownership_type":"system","package_sha256":"fixture","tags":null}],"total_count":1}`
		case "GET /api/v1/skills/" + other + "/content":
			body = `{"content":"Uploaded instructions"}`
		case "DELETE /api/v1/skills/" + other:
			deleted = true
			body = `{}`
		case "GET /api/v1/connectors":
			body = `{"connectors":[],"total_count":0}`
		case "GET /api/v1/connectors/" + other + "/credentials":
			body = `{"items":[{"id":"` + other + `"}]}`
		case "POST /api/v1/connectors/" + other + "/test":
			body = `{"tool_count":2}`
		default:
			t.Errorf("unexpected route: %s %s", r.Method, r.URL.Path)
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write([]byte(body))
	}))
	defer server.Close()

	old := modelID
	modelID = selected
	defer func() { modelID = old }()
	root, err := os.OpenRoot(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	live := &acpLive{
		client: &client{server: server.URL, http: server.Client()},
		auth:   authorization{Access: "account"}, protocol: "openai_chat_completions",
		store: &desktopSessionStore{Root: root}, sessions: map[string]acpSession{sessionID: {ID: sessionID, Model: selected}},
	}
	host := &relaySessionHost{live: live, local: &desktopRuntimeAccess{userID: userID}}
	cfg, err := host.localQuery(t.Context(), "_monkeyai/config/models/save", json.RawMessage(`{"id":"`+other+`","input":{"model_id":"personal","display_name":"My model","base_url":"https://models.example"}}`))
	if err != nil || !saved {
		t.Fatal("save failed", err)
	}
	raw, err := json.Marshal(cfg)
	if err != nil || !strings.Contains(string(raw), `"source":"mine"`) {
		t.Fatalf("catalog not refreshed: %s (%v)", raw, err)
	}
	skills := cfg.(map[string]any)["server"].(map[string]any)["skills"].([]map[string]any)
	if len(skills) != 1 || skills[0]["id"] != other || skills[0]["resourceId"] != other ||
		skills[0]["ownership_type"] != "system" || skills[0]["description"] != "" || len(skills[0]["tags"].([]any)) != 0 {
		t.Fatalf("invalid visible skill catalog: %+v", skills)
	}
	content, err := host.localQuery(t.Context(), "_monkeyai/resources/skills/content",
		json.RawMessage(`{"id":"`+other+`"}`))
	if err != nil || string(content.(json.RawMessage)) != `{"content":"Uploaded instructions"}` {
		t.Fatalf("uploaded skill body unavailable: %v", err)
	}
	_, err = host.setDesktopSessionModel(t.Context(), "_monkeyai/session/model/set", json.RawMessage(`{"sessionId":"`+sessionID+`","model":"`+other+`","thinking":{"enabled":true,"effort":"low"}}`))
	if err != nil || live.sessions[sessionID].Model != other {
		t.Fatal("model change not retained", err)
	}
	change, err := host.setDesktopSessionModel(t.Context(), "_monkeyai/session/thinking/set", json.RawMessage(`{"sessionId":"`+sessionID+`","thinking":{"enabled":false}}`))
	if err != nil || live.sessions[sessionID].Model != other || *change.(map[string]any)["thinking"].(*modelThinking).Enabled {
		t.Fatal("session thinking choice not retained", err)
	}
	credentials, err := host.localQuery(t.Context(), "_monkeyai/resources/connectors/credentials", json.RawMessage(`{"id":"`+other+`"}`))
	if err != nil || len(credentials.([]json.RawMessage)) != 1 {
		t.Fatal("credential list not adapted", err)
	}
	result, err := host.localQuery(t.Context(), "_monkeyai/resources/connectors/test", json.RawMessage(`{"id":"`+other+`"}`))
	if err != nil || string(result.(map[string]any)["result"].(json.RawMessage)) != `{"tool_count":2}` {
		t.Fatal("connector test failed", err)
	}
	_, err = host.desktopResource(t.Context(), "_monkeyai/resources/delete",
		json.RawMessage(`{"kind":"skill","id":"`+other+`","etag":"\"7\""}`))
	if err != nil || !deleted {
		t.Fatal("skill delete failed through the private resource API", err)
	}
}

func TestNativeDraftModelProvider(t *testing.T) {
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer example-key" {
			t.Error("provider key was not set")
		}
		switch r.Method + " " + r.URL.Path {
		case "GET /v1/models":
			_, _ = w.Write([]byte(`{"data":[{"id":"fixture"}]}`))
		case "POST /v1/chat/completions":
			var input struct{ Model string }
			if err := json.NewDecoder(r.Body).Decode(&input); err != nil || input.Model != "fixture" {
				t.Error("incorrect draft model")
			}
			_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"OK"}}]}`))
		default:
			t.Errorf("unexpected provider route %s %s", r.Method, r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer provider.Close()
	draft := json.RawMessage(`{"protocol":"openai_chat_completions","base_url":"` + provider.URL + `/v1","api_key":"example-key","model_id":"fixture"}`)
	for _, tc := range []struct {
		discover bool
		want     string
	}{
		{true, `{"models":[{"id":"fixture"}]}`},
		{false, `{"model":"fixture","ok":true}`},
	} {
		result, err := requestModelDraft(t.Context(), draft, tc.discover)
		if err != nil {
			t.Fatal(err)
		}
		actual, err := json.Marshal(result)
		if err != nil || string(actual) != tc.want {
			t.Fatalf("got %s, want %s (%v)", actual, tc.want, err)
		}
	}
}
