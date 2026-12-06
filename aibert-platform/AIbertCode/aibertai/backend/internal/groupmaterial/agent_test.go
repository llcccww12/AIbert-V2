package groupmaterial

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
	"uuid"

	"aibertai.local/backend/internal/identity"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Integration: exercise the member OAuth middleware and real database through
// the registered HTTP routes. The group owner and an invited administrator have
// different rights even though both are active accounts in the same deployment.
func TestGroupMaterialsPermissionsAndRevisions(t *testing.T) {
	dsn := os.Getenv("MONKEYAI_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("set MONKEYAI_TEST_DATABASE_URL to verify project material authorization and persistence")
	}
	ctx := t.Context()
	root, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(root.Close)
	schema := "test_groupmaterial_" + strings.ReplaceAll(uuid.New().String(), "-", "")
	if _, err := root.Exec(ctx, "CREATE SCHEMA "+schema); err != nil {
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
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	// Use the real identity, chat, and material migrations without installing a
	// database-wide extension in the test's private schema.
	paths, err := filepath.Glob("../../migrations/*.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range paths {
		name := filepath.Base(path)
		if name >= "000039_" && name != "000057_project_chat.up.sql" &&
			name != "000058_project_chat_materials.up.sql" && name != "000059_project_chat_workspace.up.sql" &&
			name != "000061_user_personal_subscriptions_add.up.sql" {
			continue
		}
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		exec(string(data))
	}
	account := func(name, role string) string {
		id := uuid.New().String()
		hash := sha256.Sum256([]byte(name))
		exec(`INSERT INTO users(id,name,email,role) VALUES($1,$2,$2||'@example.invalid',$3)`, id, name, role)
		exec(`INSERT INTO oauth_tokens(user_id,client_id,access_token_hash,refresh_token_hash,access_expires_at,refresh_expires_at)
VALUES($1,'groupmaterial-test',$2,$3,now()+interval '1 hour',now()+interval '2 hours')`, id, hex.EncodeToString(hash[:]), name+"-refresh")
		return id
	}
	const ownerToken, memberToken, outsiderToken = "fixture-owner", "fixture-member", "fixture-outsider"
	owner := account(ownerToken, "user")
	member := account(memberToken, "admin")
	outsider := account(outsiderToken, "user")
	otherMember := account("fixture-other-member", "user")
	group, otherGroup := uuid.New().String(), uuid.New().String()
	exec(`INSERT INTO project_chat_groups(id,owner_id,operation_id,name) VALUES($1,$3,'create-one','Project One'),($2,$3,'create-two','Project Two')`, group, otherGroup, owner)
	exec(`INSERT INTO project_chat_members(group_id,user_id,role) VALUES($1,$3,'owner'),($2,$3,'owner'),($1,$4,'member')`, group, otherGroup, owner, member)

	router := chi.NewRouter()
	router.Use(identity.NewService(pool, nil, "").RequireAgent)
	storage := memoryObjects{}
	NewService(pool).WithWorkspaceStorage(storage).RegisterAgent(router)
	request := func(method, path, token string, input any, want int) []byte {
		t.Helper()
		body, err := json.Marshal(input)
		if err != nil {
			t.Fatal(err)
		}
		r := httptest.NewRequest(method, path, bytes.NewReader(body))
		if token != "" {
			r.Header.Set("Authorization", "Bearer "+token)
		}
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("%s %s: status %d, want %d: %s", method, path, w.Code, want, w.Body)
		}
		if w.Code < 300 && w.Header().Get("Cache-Control") != "private, no-store" {
			t.Fatalf("authenticated material response can be cached: %q", w.Header().Get("Cache-Control"))
		}
		return w.Body.Bytes()
	}
	readPage := func(path, token string) page {
		t.Helper()
		var value page
		if err := json.Unmarshal(request(http.MethodGet, path, token, nil, 200), &value); err != nil {
			t.Fatal(err)
		}
		return value
	}
	readItem := func(response []byte) material {
		t.Helper()
		var value itemResult
		if err := json.Unmarshal(response, &value); err != nil {
			t.Fatal(err)
		}
		return value.Material
	}
	base := "/conversations/" + group + "/materials"
	request(http.MethodGet, base, "", nil, 401)
	request(http.MethodGet, base, outsiderToken, nil, 404)
	if empty := readPage(base, ownerToken); !empty.CanManage || empty.Materials == nil || len(empty.Materials) != 0 {
		t.Fatalf("empty owner's collection: %+v", empty)
	}
	input := changes{Title: "  项目决策  ", Body: "# 交付范围\n\n- 群成员可以看材料\n"}
	request(http.MethodPost, base, memberToken, input, 403)
	created := readItem(request(http.MethodPost, base, ownerToken, input, 201))
	if created.ID == "" || created.Title != "项目决策" || created.Body != input.Body || created.Revision != 1 || created.UpdatedAt.IsZero() {
		t.Fatalf("created material differs: %+v", created)
	}
	if memberPage := readPage(base, memberToken); memberPage.CanManage || len(memberPage.Materials) != 1 || memberPage.Materials[0].ID != created.ID {
		t.Fatalf("invited member's collection: %+v", memberPage)
	}
	path := base + "/" + created.ID
	if fetched := readItem(request(http.MethodGet, path, memberToken, nil, 200)); fetched.Body != input.Body {
		t.Fatalf("invited member did not receive the stored Markdown: %+v", fetched)
	}
	request(http.MethodGet, path, outsiderToken, nil, 404)
	wrongGroup := "/conversations/" + otherGroup + "/materials/" + created.ID
	request(http.MethodGet, wrongGroup, ownerToken, nil, 404)
	request(http.MethodDelete, wrongGroup, ownerToken, revisionInput{1}, 404)
	change := edit{changes: changes{Title: "验收", Body: "确认项目交付"}, ExpectedRevision: 1}
	request(http.MethodPatch, path, memberToken, change, 403)
	request(http.MethodDelete, path, memberToken, revisionInput{1}, 403)
	updated := readItem(request(http.MethodPatch, path, ownerToken, change, 200))
	if updated.Body != change.Body || updated.Revision != 2 {
		t.Fatalf("revision was not advanced: %+v", updated)
	}
	request(http.MethodPatch, path, ownerToken, change, 409)
	request(http.MethodDelete, path, ownerToken, revisionInput{1}, 409)
	if fetched := readItem(request(http.MethodGet, path, memberToken, nil, 200)); fetched.Revision != 2 {
		t.Fatalf("failed mutation affected revision: %+v", fetched)
	}
	// The shared workspace uses the same group identity as the material routes.
	// Exercise owner and assignee mutations, file bytes, and cross-group access through HTTP.
	exec(`INSERT INTO project_chat_members(group_id,user_id,role) VALUES($1,$2,'member')`, group, otherMember)
	tasks := "/conversations/" + group + "/workspace/tasks"
	files := "/conversations/" + group + "/workspace/files"
	request(http.MethodGet, tasks, outsiderToken, nil, 404)
	request(http.MethodPost, tasks, memberToken, taskFields{Title: "Budget", Status: "todo"}, 403)
	request(http.MethodPost, tasks, ownerToken, taskFields{Title: "Budget", Status: "todo", AssigneeID: &outsider}, 400)
	var task workspaceTask
	if err := json.Unmarshal(request(http.MethodPost, tasks, ownerToken,
		taskFields{Title: "Budget", Status: "todo", AssigneeID: &member, DueDate: "2026-12-15"}, 201), &task); err != nil {
		t.Fatal(err)
	}
	if task.ID == "" || task.AssigneeID == nil || *task.AssigneeID != member || task.Revision != 1 {
		t.Fatalf("invalid task: %+v", task)
	}
	taskPath := tasks + "/" + task.ID
	move := taskMove{revisionInput: revisionInput{1}, Status: "done"}
	request(http.MethodPatch, taskPath+"/status", "fixture-other-member", move, 403)
	request(http.MethodPatch, taskPath+"/status", memberToken, move, 200)
	request(http.MethodPatch, taskPath+"/status", memberToken, move, 409)
	request(http.MethodDelete, taskPath, memberToken, revisionInput{2}, 403)
	var board taskPage
	if err := json.Unmarshal(request(http.MethodGet, tasks, memberToken, nil, 200), &board); err != nil {
		t.Fatal(err)
	}
	if board.CanManage || len(board.Tasks) != 1 || board.Tasks[0].Status != "done" || board.Tasks[0].Revision != 2 {
		t.Fatalf("member should see the persisted status: %+v", board)
	}

	upload := func(token string, contentLength int64, want int) []byte {
		t.Helper()
		r := httptest.NewRequest(http.MethodPost, files, strings.NewReader("fixture office content"))
		r.Header.Set("Authorization", "Bearer "+token)
		r.Header.Set("Content-Type", fileMime)
		r.Header.Set("X-Project-Filename", url.PathEscape("验收记录.xlsx"))
		r.ContentLength = contentLength
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("file upload: status %d, want %d: %s", w.Code, want, w.Body)
		}
		return w.Body.Bytes()
	}
	upload(memberToken, 22, 403)
	upload(ownerToken, maxUploadBytes+1, 413)
	var file workspaceFile
	if err := json.Unmarshal(upload(ownerToken, 22, 201), &file); err != nil {
		t.Fatal(err)
	}
	if file.Name != "验收记录.xlsx" || file.ID == "" || file.SizeBytes != 22 {
		t.Fatalf("invalid stored file: %+v", file)
	}
	filePath := files + "/" + file.ID
	if got := string(request(http.MethodGet, filePath, memberToken, nil, 200)); got != "fixture office content" {
		t.Fatalf("member download differs: %q", got)
	}
	request(http.MethodGet, filePath, outsiderToken, nil, 404)
	request(http.MethodGet, "/conversations/"+otherGroup+"/workspace/files/"+file.ID, ownerToken, nil, 404)
	request(http.MethodDelete, filePath, memberToken, struct{}{}, 403)

	// A status write that reached the group lock before revocation committed must
	// recheck membership. Wait for the actual PostgreSQL blocker, not a sleep-based race.
	func() {
		ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		tx, err := pool.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback(context.Background())
		if _, err := tx.Exec(ctx, `UPDATE project_chat_groups SET revision=revision+1 WHERE id=$1`, group); err != nil {
			t.Fatal(err)
		}
		if _, err := tx.Exec(ctx, `DELETE FROM project_chat_members WHERE group_id=$1 AND user_id=$2`, group, member); err != nil {
			t.Fatal(err)
		}
		response := make(chan *httptest.ResponseRecorder, 1)
		go func() {
			r := httptest.NewRequestWithContext(ctx, http.MethodPatch, taskPath+"/status",
				strings.NewReader(`{"expectedRevision":2,"status":"doing"}`))
			r.Header.Set("Authorization", "Bearer "+memberToken)
			w := httptest.NewRecorder()
			router.ServeHTTP(w, r)
			response <- w
		}()
		blocker := int32(tx.Conn().PgConn().PID())
		for {
			var waiting bool
			if err := root.QueryRow(ctx, `SELECT EXISTS (
				SELECT FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))
			)`, blocker).Scan(&waiting); err != nil {
				t.Fatalf("status request did not reach the group lock: %v", err)
			}
			if waiting {
				break
			}
			select {
			case early := <-response:
				t.Fatalf("status request completed before the removal committed: %d", early.Code)
			case <-time.After(10 * time.Millisecond):
			}
		}
		if err := tx.Commit(ctx); err != nil {
			t.Fatal(err)
		}
		select {
		case w := <-response:
			if w.Code != http.StatusNotFound {
				t.Fatalf("removed member changed task: %d %s", w.Code, w.Body.String())
			}
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		}
	}()
	request(http.MethodDelete, taskPath, ownerToken, revisionInput{2}, 200)
	request(http.MethodGet, path, memberToken, nil, 404)
	request(http.MethodGet, filePath, memberToken, nil, 404)
	request(http.MethodDelete, filePath, ownerToken, struct{}{}, 200)
	request(http.MethodGet, filePath, ownerToken, nil, 404)
	if len(storage) != 0 {
		t.Fatalf("removed file object remains in storage")
	}
	request(http.MethodDelete, path, ownerToken, revisionInput{2}, 200)
	request(http.MethodGet, path, ownerToken, nil, 404)
	request(http.MethodPost, base, ownerToken, changes{Title: strings.Repeat("字", 121), Body: "x"}, 400)
	request(http.MethodPost, base, ownerToken, changes{Title: "超过限制", Body: strings.Repeat("字", 8001)}, 400)

	// Insert synthetic history directly to test that the page boundary includes
	// a continuation cursor, without creating 101 user-level submissions.
	exec(`INSERT INTO project_chat_materials(id,group_id,title,body)
SELECT gen_random_uuid(),$1,'记录 ' || n::text,'已归档' FROM generate_series(1,101) AS n`, group)
	first := readPage(base, ownerToken)
	second := readPage(base+"?before="+first.NextCursor, ownerToken)
	if len(first.Materials) != pageSize || first.NextCursor == "" || len(second.Materials) != 1 || second.NextCursor != "" {
		t.Fatalf("bad page limits: %d/%d; cursors %q and %q", len(first.Materials), len(second.Materials), first.NextCursor, second.NextCursor)
	}

	exec(`UPDATE project_chat_groups SET archived=true WHERE id=$1`, group)
	if archived := readPage(base, ownerToken); archived.CanManage || len(archived.Materials) == 0 {
		t.Fatal("archived group should grant read-only access to materials")
	}
	request(http.MethodPost, base, ownerToken, input, 409)
	request(http.MethodPost, tasks, ownerToken, taskFields{Title: "Budget", Status: "todo"}, 409)
	upload(ownerToken, 22, 409)

}

type memoryObjects map[string][]byte

func (m memoryObjects) Put(_ context.Context, key string, body []byte, _ string) error {
	m[key] = bytes.Clone(body)
	return nil
}

func (m memoryObjects) Get(_ context.Context, key string) (io.ReadCloser, error) {
	body, ok := m[key]
	if !ok {
		return nil, os.ErrNotExist
	}
	return io.NopCloser(bytes.NewReader(body)), nil
}

func (m memoryObjects) Delete(_ context.Context, key string) error {
	delete(m, key)
	return nil
}
