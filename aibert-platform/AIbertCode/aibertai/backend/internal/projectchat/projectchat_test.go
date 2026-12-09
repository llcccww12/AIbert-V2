package projectchat

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
	"uuid"

	"aibertai.local/backend/internal/identity"
	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func chatDatabase(t *testing.T) *pgxpool.Pool {
	t.Helper()
	dsn := os.Getenv("MONKEYAI_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("需要隔离 PostgreSQL 测试环境")
	}
	ctx := t.Context()
	root, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(root.Close)
	schema := pgx.Identifier{"test_project_chat_" + strings.ReplaceAll(uuid.New().String(), "-", "")}.Sanitize()
	if _, err = root.Exec(ctx, "CREATE SCHEMA "+schema); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := root.Exec(context.Background(), "DROP SCHEMA "+schema+" CASCADE"); err != nil {
			t.Error(err)
		}
	})
	config, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		t.Fatal(err)
	}
	config.ConnConfig.RuntimeParams["search_path"] = schema
	pool, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	// Apply the chat and identity DDL. The app integration test exercises the full
	// migration history, whose knowledge-base extension is shared across schemas.
	migrations, err := filepath.Glob("../../migrations/*.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range migrations {
		name := filepath.Base(path)
		if name >= "000039_" && name != "000057_project_chat.up.sql" && name != "000060_project_chat_replies.up.sql" && name != "000062_project_chat_lifecycle.up.sql" {
			continue
		}
		sql, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = pool.Exec(ctx, string(sql)); err != nil {
			t.Fatalf("apply %s: %v", path, err)
		}
	}
	return pool
}

// Integration: the production router and OAuth middleware must isolate the history
// and invite mutations across accounts. The shortest failure is a nonmember reading
// another group's snapshot. A single authenticated account would miss this boundary.
func TestPrivateChatAcrossAccounts(t *testing.T) {
	pool := chatDatabase(t)
	for _, name := range []string{"owner", "colleague", "outsider"} {
		var uid, grant string
		if err := pool.QueryRow(t.Context(), "INSERT INTO users(name,email,role) VALUES($1,$2,'user') RETURNING id", name, name+"@example.com").Scan(&uid); err != nil {
			t.Fatal(err)
		}
		if err := pool.QueryRow(t.Context(), "INSERT INTO oauth_grants(user_id,client_id,scopes,expires_at) VALUES($1,'monkeyai-desktop',$2,now()+interval '1 day') RETURNING id", uid, []string{"device:bind"}).Scan(&grant); err != nil {
			t.Fatal(err)
		}
		hash := sha256.Sum256([]byte("fake-" + name))
		if _, err := pool.Exec(t.Context(), "INSERT INTO oauth_tokens(user_id,client_id,grant_id,access_token_hash,refresh_token_hash,access_expires_at,refresh_expires_at) "+
			"VALUES($1,'monkeyai-desktop',$2,$3,$4,now()+interval '1 hour',now()+interval '1 day')", uid, grant, hex.EncodeToString(hash[:]), "fake-refresh-"+name); err != nil {
			t.Fatal(err)
		}
	}
	identities := identity.NewService(pool, nil, "http://localhost")
	router := chi.NewRouter()
	const prefix = "/api/v1/project-chat/v1"
	router.Route(prefix, func(r chi.Router) { Register(r, pool, identities.RequireAgent, identities.ValidCredential, nil) })
	server := httptest.NewServer(router)
	t.Cleanup(server.Close)
	call := func(user, method, path string, input any, want int) []byte {
		t.Helper()
		var body io.Reader
		if input != nil {
			encoded, err := json.Marshal(input)
			if err != nil {
				t.Fatal(err)
			}
			body = bytes.NewReader(encoded)
		}
		request, err := http.NewRequestWithContext(t.Context(), method, server.URL+prefix+path, body)
		if err != nil {
			t.Fatal(err)
		}
		user, asActor, _ := strings.Cut(user, ":")
		if asActor != "" {
			request.Header.Set("X-Chat-Actor", asActor)
		}
		if user != "" {
			request.Header.Set("Authorization", "Bearer fake-"+user)
		}
		response, err := server.Client().Do(request)
		if err != nil {
			t.Fatal(err)
		}
		defer response.Body.Close()
		data, err := io.ReadAll(response.Body)
		if err != nil || response.StatusCode != want {
			t.Fatalf("%s %s by %s: %d %s %v", method, path, user, response.StatusCode, data, err)
		}
		return data
	}
	get := func(data []byte, key string) string {
		t.Helper()
		var value map[string]any
		if err := json.Unmarshal(data, &value); err != nil {
			t.Fatal(err)
		}
		text, ok := value[key].(string)
		if !ok || text == "" {
			t.Fatalf("missing key %q in %s", key, data)
		}
		return text
	}
	call("", "GET", "/conversations", nil, 401)
	created := map[string]any{"operationId": "group-create-1", "kind": "group", "name": "Private project"}
	group := get(call("owner", "POST", "/conversations", created, 200), "id")
	if duplicate := get(call("owner", "POST", "/conversations", created, 200), "id"); duplicate != group {
		t.Fatal("duplicate group creation")
	}
	path := "/conversations/" + group
	call("colleague", "GET", path+"/snapshot", nil, 404)
	// A one-person group's snapshot must link its human owner to their account.
	// Posting the invite alone misses the desktop check that enables the button.
	var me struct {
		Actor        actor
		Capabilities map[string]int
	}
	if err := json.Unmarshal(call("owner", "GET", "/me", nil, 200), &me); err != nil {
		t.Fatal(err)
	}
	if me.Capabilities["projectAttachments"] != 0 {
		t.Fatal("advertised attachments without storage")
	}
	var initial struct{ Members []member }
	if err := json.Unmarshal(call("owner", "GET", path+"/snapshot", nil, 200), &initial); err != nil {
		t.Fatal(err)
	}
	if len(initial.Members) != 1 || initial.Members[0].Role != "owner" || initial.Members[0].OwnerActorID != me.Actor.ID {
		t.Fatal("the desktop cannot resolve the signed-in human as the group's invitation actor")
	}
	token := get(call("owner", "POST", path+"/invite-links", map[string]any{"operationId": "create-invite-1"}, 200), "token")
	if !tokenPattern.MatchString(token) {
		t.Fatal("unexpected invitation shape")
	}
	if preview := get(call("colleague", "POST", "/invite-links/preview", map[string]any{"token": token}, 200), "groupId"); preview != group {
		t.Fatal("preview selected another group")
	}
	post := func(user, op, text string) string {
		return get(call(user, "POST", path+"/messages", map[string]any{
			"operationId": op, "content": []contentBlock{{Type: "text", Text: text}},
		}, 200), "id")
	}
	if first := post("owner", "message-0001", "Decision log"); post("owner", "message-0001", "Decision log") != first {
		t.Fatal("duplicate message")
	}
	join := map[string]any{"token": token, "operationId": "accept-invite-1"}
	if joined := get(call("colleague", "POST", "/invite-links/accept", join, 200), "groupId"); joined != group {
		t.Fatal("join selected another group")
	}
	call("colleague", "POST", "/invite-links/accept", join, 200)
	history := call("colleague", "GET", path+"/messages?limit=100", nil, 200)
	if !bytes.Contains(history, []byte("Decision log")) {
		t.Fatal("colleague could not see shared history")
	}
	call("outsider", "GET", path+"/messages?limit=100", nil, 404)
	// A timestamp boundary isolates one message while still enforcing membership.
	dated := post("colleague", "dated-message", "Previous milestone")
	if _, err := pool.Exec(t.Context(), `UPDATE project_chat_messages SET created_at='2026-11-02T12:00:00Z' WHERE id=$1`, dated); err != nil {
		t.Fatal(err)
	}
	datePage := path + "/messages?all=true&from=2026-11-02T00:00:00Z&until=2026-11-03T00:00:00Z"
	window := call("colleague", "GET", datePage, nil, 200)
	if !bytes.Contains(window, []byte("Previous milestone")) || bytes.Contains(window, []byte("Decision log")) {
		t.Fatalf("message date bounds were ignored: %s", window)
	}
	call("outsider", "GET", datePage, nil, 404)
	call("outsider", "GET", "/changes?scope=conversation:"+group+"&after=0&limit=100", nil, 404)
	call("colleague", "POST", path+"/invite-links", map[string]any{"operationId": "colleague-invite-1"}, 403)
	// The desktop editor accepts 250 characters for the group topic.
	topic := strings.Repeat("题", 250)
	update := map[string]any{"expectedRevision": 2, "name": "New title", "topic": topic}
	call("colleague", "PATCH", path, map[string]any{"expectedRevision": 2, "name": "New title"}, 403)
	call("owner", "PATCH", path, map[string]any{"expectedRevision": 2, "topic": topic + "外"}, 400)
	call("owner", "PATCH", path, update, 200)
	snapshot := call("owner", "GET", path+"/snapshot", nil, 200)
	if !bytes.Contains(snapshot, []byte(topic)) {
		t.Fatal("the group topic accepted for editing was not saved")
	}
	cursor := get(snapshot, "cursor")

	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	socketURL := "ws" + strings.TrimPrefix(server.URL, "http") + prefix + "/ws"
	subscribe := func(account, after string) *websocket.Conn {
		t.Helper()
		socket, _, err := websocket.Dial(ctx, socketURL, &websocket.DialOptions{HTTPHeader: http.Header{"Authorization": {"Bearer fake-" + account}}})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = socket.CloseNow() })
		if err := wsjson.Write(ctx, socket, map[string]string{"type": "auth", "token": "fake-" + account}); err != nil {
			t.Fatal(err)
		}
		var ready clientFrame
		if err := wsjson.Read(ctx, socket, &ready); err != nil || ready.Type != "ready" {
			t.Fatalf("expected ready, got %+v %v", ready, err)
		}
		if err := wsjson.Write(ctx, socket, clientFrame{Type: "subscribe", Scope: "conversation:" + group, After: after}); err != nil {
			t.Fatal(err)
		}
		return socket
	}
	socket := subscribe("owner", cursor)
	id := post("colleague", "message-0002", "Review ready")
	var pushed changeBatch
	if err := wsjson.Read(ctx, socket, &pushed); err != nil || pushed.Type != "changes" || len(pushed.Changes) != 1 || pushed.Changes[0].EntityID != id {
		t.Fatalf("member message was not published in the owner conversation stream: %+v %v", pushed, err)
	}
	delta := call("owner", "GET", "/changes?scope=conversation:"+group+"&after="+cursor+"&limit=100", nil, 200)
	if !bytes.Contains(delta, []byte("Review ready")) {
		t.Fatal("reconnect did not replay colleague message")
	}
	call("owner", "POST", path+"/invite-links/revoke", map[string]any{"token": token, "operationId": "revoke-invite-1"}, 200)
	call("outsider", "POST", "/invite-links/accept", join, 404)
	var self struct{ Actor actor }
	if err := json.Unmarshal(call("colleague", "GET", "/me", nil, 200), &self); err != nil {
		t.Fatal(err)
	}
	// The production directory is group-scoped, and only the group owner may add
	// an employee who has not joined. Link tests cannot cover direct admission.
	var candidates struct{ Employees []actor }
	readCandidates := func(query string) []actor {
		t.Helper()
		candidates.Employees = nil
		if err := json.Unmarshal(call("owner", "GET", path+"/invite-candidates?q="+query, nil, 200), &candidates); err != nil {
			t.Fatal(err)
		}
		return candidates.Employees
	}
	list := readCandidates("OUTSIDER")
	if len(list) != 1 || list[0].Name != "outsider" {
		t.Fatal("owner could not find an employee outside the group by name")
	}
	if matched := readCandidates(list[0].ID); len(matched) != 1 || matched[0].ID != list[0].ID {
		t.Fatal("exact account ID could not identify the employee")
	}
	call("colleague", "GET", path+"/invite-candidates", nil, 403)
	call("outsider", "GET", path+"/invite-candidates", nil, 404)
	addEmployee := map[string]string{"actorId": list[0].ID, "action": "addEmployee"}
	call("colleague", "POST", path+"/members", addEmployee, 403)
	call("outsider", "GET", path+"/snapshot", nil, 404)
	call("owner", "POST", path+"/members", addEmployee, 200)
	call("owner", "POST", path+"/members", addEmployee, 200)
	if len(readCandidates("OUTSIDER")) != 0 {
		t.Fatal("the directory still offers an existing member")
	}
	if !bytes.Contains(call("outsider", "GET", path+"/messages?limit=100", nil, 200), []byte("Decision log")) {
		t.Fatal("the directly added employee could not see the group's history")
	}

	bot := get(call("owner", "POST", "/actors", map[string]string{
		"kind": "bot", "externalId": "owned-bot", "name": "Project partner", "operationId": "register-bot-1",
	}, 200), "id")
	inviteBot := map[string]string{"actorId": bot, "action": "invite"}
	call("colleague", "POST", path+"/members", inviteBot, 403)
	call("owner", "POST", path+"/members", inviteBot, 200)
	if !bytes.Contains(call("owner", "GET", path+"/members", nil, 200), []byte("Project partner")) {
		t.Fatal("the added AI partner was missing from the member list")
	}
	// The private service must implement the desktop's existing reply protocol.
	// A mention appearing in history alone would pass the earlier group test.
	claimBody := map[string]any{"operationId": "claim-partner-1", "executorId": "desktop-executor-1", "accessPolicyVersion": 1, "planVersion": 1}
	if data := call("owner:"+bot, "POST", "/executions/claim", claimBody, 200); !bytes.Equal(bytes.TrimSpace(data), []byte(`{"execution":null}`)) {
		t.Fatalf("an idle companion received execution work: %s", data)
	}
	mention := func(operation string) string {
		return get(call("colleague", "POST", path+"/messages", map[string]any{
			"operationId": operation, "mentions": []string{bot},
			"content": []contentBlock{{Type: "text", Text: "@Project partner What is the next milestone?"}},
		}, 200), "id")
	}
	available := func(user string, pending, enabled bool) {
		t.Helper()
		var probe struct {
			Items []struct{ Pending, Enabled bool }
		}
		data := call(user, "POST", "/executions/availability", map[string]any{"botIds": []string{bot}}, 200)
		if err := json.Unmarshal(data, &probe); err != nil || len(probe.Items) != 1 || probe.Items[0].Pending != pending || probe.Items[0].Enabled != enabled {
			t.Fatalf("unexpected availability for %s: %s (%v)", user, data, err)
		}
	}
	mention("before-chat-grant")
	available("owner", false, true)
	grantChat := map[string]any{"operationId": "grant-chat-1", "actorId": bot, "access": "chat", "expectedRevision": 1}
	call("colleague", "POST", path+"/bot-access", grantChat, 403)
	call("owner", "POST", path+"/bot-access", grantChat, 200)
	call("owner", "POST", path+"/bot-access", map[string]any{"operationId": "grant-tools-1", "actorId": bot, "access": "tools", "expectedRevision": 2}, 400)
	source := mention("shared-reply-source")
	if again := mention("shared-reply-source"); again != source {
		t.Fatal("replaying the source message created another request")
	}
	available("owner", true, true)
	available("colleague", false, false)
	call("colleague:"+bot, "POST", "/executions/claim", claimBody, 403)
	claim := func(op string) *executionView {
		t.Helper()
		claimBody["operationId"] = op
		var lease struct{ Execution *executionView }
		if err := json.Unmarshal(call("owner:"+bot, "POST", "/executions/claim", claimBody, 200), &lease); err != nil {
			t.Fatal(err)
		}
		return lease.Execution
	}
	lease := claim("claim-partner-2")
	if lease == nil || lease.SourceID != source || lease.RequesterID != self.Actor.ID || lease.AccessMode != "chat" || lease.Epoch != 1 || lease.AccessRevision != 2 {
		t.Fatalf("incorrect desktop execution lease: %+v", lease)
	}
	if replay := claim("claim-partner-2"); replay == nil || replay.ID != lease.ID || claim("claim-while-running") != nil {
		t.Fatal("a retried claim did not recover its lease, or a new claim repeated the same work")
	}
	execute := path + "/executions/" + lease.ID
	wrong := map[string]any{"operationId": "heartbeat-1", "action": "heartbeat", "executorId": "different-computer", "epoch": 1}
	call("owner:"+bot, "POST", execute, wrong, 409)
	wrong["executorId"] = claimBody["executorId"]
	call("owner:"+bot, "POST", execute, wrong, 200)
	cursor = get(call("colleague", "GET", path+"/snapshot", nil, 200), "cursor")
	colleagueSocket := subscribe("colleague", cursor)
	complete := map[string]any{"operationId": "complete-partner-1", "action": "complete", "executorId": claimBody["executorId"], "epoch": 1,
		"content": []contentBlock{
			{Type: "card", Namespace: "aibert.quote", SchemaRevision: 1, Data: map[string]any{"messageId": source, "excerpt": "Untrusted quote"}},
			{Type: "text", Text: "Validate the delivery checklist."},
			{Type: "card", Namespace: "aibert.work-record", Data: map[string]any{"sessionId": "private-session-identifier"}},
		}}
	call("colleague:"+bot, "POST", execute, complete, 403)
	call("owner", "POST", execute, complete, 403)
	call("owner:"+bot, "POST", execute, complete, 200)
	call("owner:"+bot, "POST", execute, complete, 200)
	available("owner", false, true)
	var live json.RawMessage
	if err := wsjson.Read(ctx, colleagueSocket, &live); err != nil || !bytes.Contains(live, []byte("Validate the delivery checklist.")) {
		t.Fatalf("the colleague did not receive the shared reply over WebSocket: %s %v", live, err)
	}
	for _, account := range []string{"owner", "colleague"} {
		page := call(account, "GET", path+"/messages", nil, 200)
		if bytes.Count(page, []byte("Validate the delivery checklist.")) != 1 || bytes.Contains(page, []byte("private-session-identifier")) || bytes.Contains(page, []byte("Untrusted quote")) {
			t.Fatalf("%s did not see exactly one sanitized reply: %s", account, page)
		}
		var messages []message
		if err := json.Unmarshal(page, &messages); err != nil || messages[0].AuthorID != bot || messages[0].Author.Kind != "bot" || messages[0].Content[0].Data["messageId"] != source {
			t.Fatalf("%s did not see the reply from the mentioned companion: %s", account, page)
		}
	}
	replayed := call("colleague", "GET", "/changes?scope=conversation:"+group+"&after="+cursor, nil, 200)
	if !bytes.Contains(replayed, []byte("Validate the delivery checklist.")) {
		t.Fatalf("the colleague's live change feed did not include the reply: %s", replayed)
	}
	mention("revoke-while-executing")
	revoked := claim("claim-before-revoke")
	if revoked == nil {
		t.Fatal("expected a lease before changing permissions")
	}
	call("owner", "POST", path+"/bot-access", map[string]any{"operationId": "revoke-chat-1", "actorId": bot, "access": "none", "expectedRevision": 2}, 200)
	call("owner:"+bot, "POST", path+"/executions/"+revoked.ID, complete, 409)
	ownerSource := get(call("owner", "POST", path+"/messages", map[string]any{
		"operationId": "owner-mention-1", "mentions": []string{bot},
		"content": []contentBlock{{Type: "text", Text: "@Project partner Please check the next milestone."}},
	}, 200), "id")
	ownerLease := claim("claim-owner-mention")
	if ownerLease == nil || ownerLease.SourceID != ownerSource || ownerLease.AccessMode != "chat" {
		t.Fatalf("owner's private option should still reply using the isolated lane: %+v", ownerLease)
	}
	if _, err := pool.Exec(t.Context(), "UPDATE project_chat_executions SET deadline=now()-interval '1 second' WHERE id=$1", ownerLease.ID); err != nil {
		t.Fatal(err)
	}
	expired := call("owner", "GET", path+"/execution-failures?sourceIds="+ownerSource, nil, 200)
	if !bytes.Contains(expired, []byte(`"failure_code":"RUNTIME_TIMEOUT"`)) || claim("claim-expired-turn") != nil {
		t.Fatalf("an expired reply should show a failure and never auto-run again: %s", expired)
	}
	call("owner", "POST", path+"/bot-access", map[string]any{"operationId": "grant-chat-again", "actorId": bot, "access": "chat", "expectedRevision": 3}, 200)
	call("owner:"+bot, "POST", path+"/executions/"+revoked.ID, complete, 409)
	available("owner", false, true)

	call("owner", "POST", path+"/members", map[string]any{"actorId": self.Actor.ID, "action": "remove"}, 200)
	call("colleague", "GET", path+"/snapshot", nil, 404)
	call("colleague", "POST", path+"/messages", map[string]any{"operationId": "message-0003", "content": []contentBlock{{Type: "text", Text: "Should not persist"}}}, 404)
}
