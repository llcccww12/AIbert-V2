package session

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"aibertai.local/backend/internal/resource"
	"github.com/go-chi/chi/v5"
)

func TestEnterpriseSharedTaskPolicyDatabase(t *testing.T) {
	s, identities, ownerID, token := sessionDBFixture(t)
	groupID, sameGroupID, externalID, sessionID := resource.ID(), resource.ID(), resource.ID(), resource.ID()
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := s.pool.Exec(t.Context(), query, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO users(id,name,email) VALUES
	  ($1,'Same group','same-group@example.com'), ($2,'External group','external@example.com')`, sameGroupID, externalID)
	exec(`INSERT INTO groups(id,name,created_by_user_id) VALUES ($1,'Team',$2)`, groupID, ownerID)
	exec(`INSERT INTO group_users(group_id,user_id,assigned_by_user_id) VALUES ($1,$2,$2),($1,$3,$2)`,
		groupID, ownerID, sameGroupID)
	exec(`INSERT INTO sessions(id,owner_user_id,title,session_type,client_type,client_name,started_at,last_active_at,host_verified,placeholder)
	  VALUES($1,$2,'Verification','conversation','desktop','AIbert',now(),now(),true,false)`, sessionID, ownerID)
	hash := sha256.Sum256([]byte(token))
	exec(`UPDATE oauth_grants SET scopes=ARRAY['session:report'] WHERE id=(SELECT grant_id FROM oauth_tokens WHERE access_token_hash=$1)`,
		hex.EncodeToString(hash[:]))

	agent := chi.NewRouter()
	agent.Use(identities.RequireAgent)
	s.RegisterAgent(agent)
	// The real application wraps RegisterAdmin with RequireAdmin. Use
	// a valid authenticated actor here to exercise the mutation transaction.
	admin := chi.NewRouter()
	admin.Use(identities.RequireAgent)
	s.RegisterAdmin(admin)
	request := func(router http.Handler, method, path string, status int) []byte {
		t.Helper()
		req := httptest.NewRequest(method, path, nil)
		req.Header.Set("Authorization", "Bearer "+token)
		writer := httptest.NewRecorder()
		router.ServeHTTP(writer, req)
		if writer.Code != status {
			t.Fatalf("%s %s: %d want %d: %s", method, path, writer.Code, status, writer.Body.String())
		}
		return writer.Body.Bytes()
	}
	access := func(memberID string, expected bool) {
		t.Helper()
		var value struct{ Allowed bool }
		response := request(agent, "GET", "/sessions/"+sessionID+"/shared-task-access?member_id="+memberID, 200)
		if err := json.Unmarshal(response, &value); err != nil || value.Allowed != expected {
			t.Fatalf("expected allowed=%t, response %s (%v)", expected, response, err)
		}
	}
	access(sameGroupID, true)
	access(externalID, false)
	grantPath := "/sessions/" + sessionID + "/sharing-grants/" + externalID
	request(admin, "PUT", grantPath, 204)
	access(externalID, true)
	exec(`UPDATE users SET status='disabled' WHERE id=$1`, externalID)
	access(externalID, false)
	exec(`UPDATE users SET status='active' WHERE id=$1`, externalID)
	request(admin, "DELETE", grantPath, 204)
	access(externalID, false)
	exec(`UPDATE group_users SET removed_at=now() WHERE user_id=$1`, sameGroupID)
	access(sameGroupID, false)
	exec(`UPDATE sessions SET client_deleted_at=now() WHERE id=$1`, sessionID)
	access(ownerID, false)
}
