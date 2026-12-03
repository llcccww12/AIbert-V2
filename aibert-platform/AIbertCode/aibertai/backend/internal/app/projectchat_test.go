package app

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"aibertai.local/backend/internal/identity"
	"aibertai.local/backend/internal/resource"
	"github.com/go-chi/chi/v5"
)

// Integration: exercise the real mounted chat and material routes using the same bearer
// middleware and shared schema. Separate module tests cannot detect a shadowed material route.
func TestPrivateProjectChatRoutes(t *testing.T) {
	pool := designAppDatabase(t)
	ctx := t.Context()
	for _, user := range []string{"owner", "colleague"} {
		id := resource.ID()
		if _, err := pool.Exec(ctx, `INSERT INTO users(id,name,email) VALUES($1,$2,$3)`, id, user, user+"@project.example.test"); err != nil {
			t.Fatal(err)
		}
		hash := sha256.Sum256([]byte(user))
		if _, err := pool.Exec(ctx, `INSERT INTO oauth_tokens(user_id,client_id,access_token_hash,refresh_token_hash,access_expires_at,refresh_expires_at)
			VALUES($1,'test',$2,$3,now()+interval '1 hour',now()+interval '2 hours')`, id, hex.EncodeToString(hash[:]), "project-refresh-"+user); err != nil {
			t.Fatal(err)
		}
	}
	router := chi.NewRouter()
	registerProjectChat(router, pool, identity.NewService(pool, nil, "https://project.example.test"), nil)
	call := func(method, path, who string, body any, code int) *httptest.ResponseRecorder {
		t.Helper()
		data, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		request := httptest.NewRequest(method, "/api/v1/project-chat/v1"+path, bytes.NewReader(data))
		request.Header.Set("Content-Type", "application/json")
		if who != "" {
			request.Header.Set("Authorization", "Bearer "+who)
		}
		response := httptest.NewRecorder()
		router.ServeHTTP(response, request)
		if response.Code != code {
			t.Fatalf("%s %s: status %d, expected %d. %s", method, path, response.Code, code, response.Body.String())
		}
		return response
	}
	result := func(response *httptest.ResponseRecorder) map[string]any {
		t.Helper()
		var value map[string]any
		if err := json.Unmarshal(response.Body.Bytes(), &value); err != nil {
			t.Fatal(err)
		}
		return value
	}
	call(http.MethodGet, "/me", "", nil, 401)
	created := result(call(http.MethodPost, "/conversations", "owner", map[string]any{
		"operationId": "create-project", "kind": "group", "name": "Release plan", "participants": []string{},
	}, 200))
	id, ok := created["id"].(string)
	if !ok || id == "" {
		t.Fatalf("missing room ID: %v", created)
	}
	room := "/conversations/" + id
	material := map[string]string{"title": "Release decision", "body": "Run validation before release."}
	call(http.MethodGet, room+"/materials", "colleague", nil, 404)
	call(http.MethodPost, room+"/materials", "owner", material, 201)
	invitation := result(call(http.MethodPost, room+"/invite-links", "owner", map[string]string{"operationId": "invite-project"}, 200))
	call(http.MethodPost, "/invite-links/accept", "colleague", map[string]any{"operationId": "accept-project", "token": invitation["token"]}, 200)
	call(http.MethodPost, room+"/messages", "colleague", map[string]any{
		"operationId": "message-project", "content": []map[string]string{{"type": "text", "text": "Ready for review"}}, "mentions": []string{},
	}, 200)
	if response := call(http.MethodGet, room+"/messages", "owner", nil, 200); !bytes.Contains(response.Body.Bytes(), []byte("Ready for review")) {
		t.Fatalf("persisted message missing: %s", response.Body.String())
	}
	materials := result(call(http.MethodGet, room+"/materials", "colleague", nil, 200))
	if materials["canManage"] != false || len(materials["materials"].([]any)) != 1 {
		t.Fatalf("wrong colleague material grants: %v", materials)
	}
	call(http.MethodPost, room+"/materials", "colleague", material, 403)
}
