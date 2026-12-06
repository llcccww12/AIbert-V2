package identity

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"aibertai.local/backend/internal/audit"
	"aibertai.local/backend/logging"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func TestAdminGetUserByID(t *testing.T) {
	pool := emailDatabase(t)
	service := NewService(pool, authenticationStub{json.RawMessage(`{"password_enabled":true}`)}, "http://localhost")
	user, err := service.insertUser(t.Context(), "账户详情成员", "account-details@example.com", "user", "")
	if err != nil {
		t.Fatal(err)
	}
	router := chi.NewRouter()
	service.RegisterAdmin(router)

	response := httptest.NewRecorder()
	router.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/users/"+user.ID, nil))
	if response.Code != http.StatusOK {
		t.Fatalf("读取成员失败: %d %s", response.Code, response.Body.String())
	}
	var fetched User
	if err := json.Unmarshal(response.Body.Bytes(), &fetched); err != nil {
		t.Fatal(err)
	}
	if fetched.ID != user.ID || fetched.Name != user.Name || fetched.Email != user.Email || fetched.Role != user.Role || fetched.Status != user.Status || fetched.JoinedAt.IsZero() {
		t.Fatalf("成员资料不完整: %+v", fetched)
	}

	missing := httptest.NewRecorder()
	router.ServeHTTP(missing, httptest.NewRequest(http.MethodGet, "/users/00000000-0000-4000-8000-000000000001", nil))
	if missing.Code != http.StatusNotFound {
		t.Fatalf("不存在的成员应返回 404: %d %s", missing.Code, missing.Body.String())
	}
}

func TestPatchUserPromotesWithoutChangingPassword(t *testing.T) {
	pool := emailDatabase(t)
	service := newTestService(pool, authenticationStub{json.RawMessage(`{"password_enabled":true}`)}, "http://localhost")
	router := chi.NewRouter()
	service.RegisterAdmin(router)

	for _, tc := range []struct {
		name             string
		existingPassword string
		requestPassword  string
	}{
		{name: "without_password"},
		{name: "keeps_existing_password", existingPassword: "original-password-123"},
		{name: "ignores_legacy_request_password", existingPassword: "original-password-123", requestPassword: "replacement-password-123"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			passwordHash := ""
			if tc.existingPassword != "" {
				var err error
				passwordHash, err = hashPassword(tc.existingPassword)
				if err != nil {
					t.Fatal(err)
				}
			}
			user, err := service.insertUser(t.Context(), tc.name, tc.name+"@example.com", "user", passwordHash)
			if err != nil {
				t.Fatal(err)
			}
			input := map[string]string{"name": user.Name, "role": "admin", "status": "active"}
			if tc.requestPassword != "" {
				input["password"] = tc.requestPassword
			}
			body, err := json.Marshal(input)
			if err != nil {
				t.Fatal(err)
			}
			request := httptest.NewRequest(http.MethodPatch, "/users/"+user.ID, bytes.NewReader(body))
			request = request.WithContext(context.WithValue(request.Context(), userContextKey{}, User{ID: "current-admin"}))
			response := httptest.NewRecorder()
			router.ServeHTTP(response, request)
			if response.Code != http.StatusOK {
				t.Fatalf("提升管理员失败: status=%d body=%s", response.Code, response.Body.String())
			}
			var updated User
			if err := json.Unmarshal(response.Body.Bytes(), &updated); err != nil {
				t.Fatal(err)
			}
			if updated.ID != user.ID || updated.Role != "admin" {
				t.Fatalf("角色未更新: %+v", updated)
			}
			var savedHash *string
			if err := pool.QueryRow(t.Context(), "SELECT password_hash FROM users WHERE id = $1", user.ID).Scan(&savedHash); err != nil {
				t.Fatal(err)
			}
			if passwordHash == "" && savedHash != nil || passwordHash != "" && (savedHash == nil || *savedHash != passwordHash) {
				t.Fatalf("提升管理员不应修改密码: got %v, want original hash", savedHash)
			}
			if tc.existingPassword != "" {
				authCall(t, service, "/admin/login", map[string]string{"email": user.Email, "password": tc.existingPassword}, http.StatusOK)
			}
		})
	}
}

// PostgreSQL integration: the authenticated member PATCH and /me routes must enforce the
// per-user subscription contract. Existing profile edits do not verify that an explicit
// true survives an old request or a restart, or that a member cannot change their own policy.
func TestPersonalSubscriptionsPolicy(t *testing.T) {
	ctx := t.Context()
	pool := emailDatabase(t)
	migrate := func(direction string) {
		t.Helper()
		query, err := os.ReadFile("../../migrations/000061_user_personal_subscriptions_add." + direction + ".sql")
		if err != nil {
			t.Fatal(err)
		}
		if _, err := pool.Exec(ctx, string(query)); err != nil {
			t.Fatal(err)
		}
	}
	migrate("down")
	service := newTestService(pool, nil, "http://localhost")
	ids := map[string]string{}
	for _, name := range []string{"admin", "member", "other"} {
		role := "user"
		if name == "admin" {
			role = "admin"
		}
		user, err := service.insertUser(ctx, name, name+"@example.test", role, "")
		if err != nil {
			t.Fatal(err)
		}
		ids[name] = user.ID
		if _, err := pool.Exec(ctx, `INSERT INTO browser_sessions(user_id,token_hash,authentication_method,expires_at)
			VALUES($1,$2,'password',now()+interval '1 hour')`, user.ID, tokenHash(name+"-cookie")); err != nil {
			t.Fatal(err)
		}
		if _, err := pool.Exec(ctx, `INSERT INTO oauth_tokens(user_id,client_id,access_token_hash,refresh_token_hash,access_expires_at,refresh_expires_at)
			VALUES($1,'monkeyai-desktop',$2,$3,now()+interval '1 hour',now()+interval '1 day')`,
			user.ID, tokenHash(name+"-bearer"), tokenHash(name+"-refresh")); err != nil {
			t.Fatal(err)
		}
	}
	migrate("up")

	newHandler := func(db *pgxpool.Pool) http.Handler {
		service := newTestService(db, nil, "http://localhost")
		logger := slog.Default()
		router := chi.NewRouter()
		router.Use(logging.HTTP(logger))
		router.Route("/api/admin/v1", func(admin chi.Router) {
			admin.Use(service.RequireAdmin)
			admin.Use(audit.NewService(db, logger).Middleware(func(r *http.Request) audit.Actor {
				user, _ := UserFromContext(r.Context())
				return audit.Actor{ID: user.ID, Name: user.Name, Email: user.Email}
			}))
			service.RegisterAdmin(admin)
		})
		router.Route("/api/v1", func(agent chi.Router) {
			agent.Use(service.RequireAgent)
			service.RegisterAgent(agent)
		})
		return router
	}
	handler := newHandler(pool)
	call := func(method, path, name, body string, status int) []byte {
		t.Helper()
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		if name != "" {
			req.AddCookie(&http.Cookie{Name: sessionCookie, Value: name + "-cookie"})
			req.Header.Set("Authorization", "Bearer "+name+"-bearer")
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, req)
		if w.Code != status {
			t.Fatalf("%s %s as %s: got %d, want %d: %s", method, path, name, w.Code, status, w.Body)
		}
		return w.Body.Bytes()
	}
	assertPolicy := func(user User, name string, allowed bool) {
		t.Helper()
		if user.ID != ids[name] || user.AllowPersonalSubscriptions == nil || *user.AllowPersonalSubscriptions != allowed {
			t.Fatalf("expected %s policy %t, got %+v", name, allowed, user)
		}
	}
	decodeUser := func(body []byte) User {
		t.Helper()
		var user User
		if err := json.Unmarshal(body, &user); err != nil {
			t.Fatal(err)
		}
		return user
	}

	collection := "/api/admin/v1/users"
	target := collection + "/" + ids["member"]
	grant := `{"allow_personal_subscriptions":true}`
	assertPolicy(decodeUser(call("GET", "/api/v1/me", "member", "", 200)), "member", false)
	call("PATCH", target, "member", grant, 403)
	call("PATCH", "/api/v1/me", "member", grant, 405)
	call("GET", target, "other", "", 403)
	call("PATCH", target, "admin", `{"allow_personal_subscriptions":null}`, 400)

	assertPolicy(decodeUser(call("PATCH", target, "admin", grant, 200)), "member", true)
	legacy := `{"name":"Legacy change","role":"user","status":"active"}`
	if edited := decodeUser(call("PATCH", target, "admin", legacy, 200)); edited.Name != "Legacy change" {
		t.Fatalf("legacy update failed: %+v", edited)
	}
	assertPolicy(decodeUser(call("GET", "/api/v1/me?user_id="+ids["member"], "other", "", 200)), "other", false)

	poolConfig := pool.Config()
	pool.Close()
	reopened, err := pgxpool.NewWithConfig(ctx, poolConfig)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(reopened.Close)
	handler = newHandler(reopened)
	assertPolicy(decodeUser(call("GET", "/api/v1/me", "member", "", 200)), "member", true)
	assertPolicy(decodeUser(call("GET", target, "admin", "", 200)), "member", true)
	var list struct{ Users []User }
	if err := json.Unmarshal(call("GET", collection, "admin", "", 200), &list); err != nil {
		t.Fatal(err)
	}
	var listed User
	for _, user := range list.Users {
		if user.ID == ids["member"] {
			listed = user
			break
		}
	}
	assertPolicy(listed, "member", true)
	revoke := `{"name":"Legacy change","role":"user","status":"active","allow_personal_subscriptions":false}`
	assertPolicy(decodeUser(call("PATCH", target, "admin", revoke, 200)), "member", false)
	assertPolicy(decodeUser(call("GET", "/api/v1/me", "member", "", 200)), "member", false)
	for _, allowed := range []string{"true", "false"} {
		var count int
		err := reopened.QueryRow(ctx, `SELECT count(*) FROM audits WHERE actor_user_id=$1
			AND target_id=$2 AND action='update' AND result='success'
			AND request_params->'value'->>'allow_personal_subscriptions'=$3`,
			ids["admin"], ids["member"], allowed).Scan(&count)
		if err != nil || count != 1 {
			t.Fatalf("audit for allow=%s: count=%d err=%v", allowed, count, err)
		}
	}
}
