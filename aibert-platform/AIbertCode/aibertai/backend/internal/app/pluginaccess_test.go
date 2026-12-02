package app

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"aibertai.local/backend/internal/identity"
	"aibertai.local/backend/internal/pluginmarket"
	"aibertai.local/backend/internal/resource"
	"github.com/go-chi/chi/v5"
)

// Integration: a parent grant must cover a child member but must never
// authorize other departments or let a previously issued public ticket survive.
func TestPluginDepartmentAccess(t *testing.T) {
	pool := designAppDatabase(t)
	ctx := t.Context()
	parent, child, sibling, member, other := resource.ID(), resource.ID(), resource.ID(), resource.ID(), resource.ID()
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, query, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO groups(id,name) VALUES($1,'Engineering')`, parent)
	exec(`INSERT INTO groups(id,name,parent_id) VALUES($1,'Platform',$2)`, child, parent)
	exec(`INSERT INTO groups(id,name) VALUES($1,'Operations')`, sibling)
	for _, token := range []string{"member", "other"} {
		id := member
		if token == "other" {
			id = other
		}
		exec(`INSERT INTO users(id,name,email) VALUES($1,$2,$3)`, id, token, token+"@example.test")
		digest := sha256.Sum256([]byte(token))
		exec(`INSERT INTO oauth_tokens(user_id,client_id,access_token_hash,refresh_token_hash,access_expires_at,refresh_expires_at)
			VALUES($1,'test',$2,$3,now()+interval '1 hour',now()+interval '2 hours')`, id, hex.EncodeToString(digest[:]), token)
	}
	exec(`INSERT INTO group_users(group_id,user_id,assigned_by_user_id) VALUES($1,$2,$2)`, child, member)
	exec(`INSERT INTO group_users(group_id,user_id,assigned_by_user_id) VALUES($1,$2,$2)`, sibling, other)

	dir := t.TempDir()
	const id = "c000000000000000000000001"
	packageBytes := []byte("department fixture")
	digest := sha256.Sum256(packageBytes)
	release := hex.EncodeToString(digest[:])
	data, err := json.Marshal([]resource.Object{{
		"id": id, "ghostId": "department-demo", "name": "Dept Fixture",
		"currentRelease": resource.Object{
			"id": release, "sha256": release, "version": "1.0.0", "sizeBytes": len(packageBytes),
			"publishedAt": "2026-11-01T00:00:00.000Z",
			"manifest":    resource.Object{"id": "department-demo", "name": "Dept Fixture", "version": "1.0.0"},
		},
	}})
	if err != nil {
		t.Fatal(err)
	}
	for name, bytes := range map[string][]byte{"catalog.json": data, release + ".cindy": packageBytes} {
		if err := os.WriteFile(filepath.Join(dir, name), bytes, 0600); err != nil {
			t.Fatal(err)
		}
	}

	const origin = "http://localhost:8080"
	ids := identity.NewService(pool, nil, origin)
	router, admin := chi.NewRouter(), chi.NewRouter()
	if err := pluginmarket.Register(router, admin, dir, origin, ids.RequireAgent, pool); err != nil {
		t.Fatal(err)
	}
	router.Mount("/admin", admin)
	get := func(path, token string, want int) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(http.MethodGet, path, nil)
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		if w.Code != want {
			t.Fatalf("GET %s status %d, want %d: %s", req.URL.Path, w.Code, want, w.Body)
		}
		return w
	}
	detail := "/api/plugins/" + id
	download := detail + "/releases/" + release + "/download"
	ticket := func(w *httptest.ResponseRecorder) string {
		t.Helper()
		var data struct{ URL string }
		if json.Unmarshal(w.Body.Bytes(), &data) != nil || data.URL == "" {
			t.Fatalf("no download URL: %s", w.Body)
		}
		u, err := url.Parse(data.URL)
		if err != nil {
			t.Fatal(err)
		}
		return u.RequestURI()
	}

	publicLink := ticket(get(download, "other", http.StatusOK))
	get(publicLink, "", http.StatusOK)
	req := httptest.NewRequest(http.MethodPatch, "/admin/plugin-market/"+id+"/authorization",
		strings.NewReader(`{"groupIds":["`+parent+`"]}`))
	req.Header.Set("Origin", origin)
	w := httptest.NewRecorder()
	router.ServeHTTP(w, req)
	if w.Code != http.StatusNoContent {
		t.Fatalf("department grant failed: %d %s", w.Code, w.Body)
	}
	for _, path := range []string{"/api/plugins", "/api/plugins/catalog", "/api/plugins/recommendations"} {
		if strings.Contains(get(path, "other", 200).Body.String(), id) || !strings.Contains(get(path, "member", 200).Body.String(), id) {
			t.Fatalf("department visibility incorrect on %s", path)
		}
	}
	get(detail, "member", 200)
	get(detail, "other", 404)
	get(download, "other", 404)
	get(publicLink, "", 404)
	link := ticket(get(download, "member", 200))
	get(link, "", 401)
	get(link, "other", 404)
	if body := get(link, "member", 200).Body.String(); body != string(packageBytes) {
		t.Fatalf("wrong package received: %q", body)
	}
	exec(`UPDATE group_users SET removed_at=now() WHERE group_id=$1 AND user_id=$2`, child, member)
	get(link, "member", 404)
	get(detail, "member", 404)
}
