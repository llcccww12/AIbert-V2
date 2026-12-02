package app

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"aibertai.local/backend/internal/config"
	"aibertai.local/backend/internal/resource"
	"github.com/jackc/pgx/v5/pgxpool"
)

func TestResourceIntegration(t *testing.T) {
	dsn := os.Getenv("MONKEYAI_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("设置 MONKEYAI_TEST_DATABASE_URL 和 MONKEYAI_S3_* 运行 PostgreSQL / RustFS 集成测试")
	}
	ctx := context.Background()
	root, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	schema := "test_resources_" + strings.ReplaceAll(resource.ID(), "-", "")
	if _, err = root.Exec(ctx, "CREATE SCHEMA "+schema); err != nil {
		t.Fatal(err)
	}
	defer root.Exec(ctx, "DROP SCHEMA "+schema+" CASCADE")
	cfg, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		t.Fatal(err)
	}
	cfg.ConnConfig.RuntimeParams["search_path"] = schema
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	migrations, err := filepath.Glob(filepath.Join("..", "..", "migrations", "*.up.sql"))
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range migrations {
		up, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = pool.Exec(ctx, string(up)); err != nil {
			t.Fatal(err)
		}
	}
	storage, err := resource.NewS3(ctx)
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("MONKEYAI_MCP_ALLOWED_CIDRS", "127.0.0.0/8")
	handler, err := newMemberTestHandler(ctx, slog.New(slog.NewTextHandler(io.Discard, nil)), pool, config.Config{PublicURL: "http://localhost:8080", InitialAdminName: "测试管理员", InitialAdminEmail: "resources@example.com", InitialAdminPassword: "resource-test-password"})
	if err != nil {
		t.Fatal(err)
	}
	if err = storage.Ping(ctx); err != nil {
		t.Fatalf("应用启动后 Bucket 不可访问: %v", err)
	}
	if err = storage.Init(ctx); err != nil {
		t.Fatalf("重复初始化: %v", err)
	}
	var cookie *http.Cookie
	call := func(method, path string, body any, token, revision string) (int, resource.Object, http.Header) {
		t.Helper()
		var b []byte
		if body != nil {
			b, _ = json.Marshal(body)
		}
		req := httptest.NewRequest(method, path, bytes.NewReader(b))
		req.Header.Set("Content-Type", "application/json")
		if cookie != nil {
			req.AddCookie(cookie)
		}
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		if revision != "" {
			req.Header.Set("If-Match", revision)
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, req)
		if method == "POST" && path == "/api/auth/v1/admin/login" {
			cookies := w.Result().Cookies()
			if len(cookies) > 0 {
				cookie = cookies[0]
			}
		}
		out := resource.Object{}
		_ = json.Unmarshal(w.Body.Bytes(), &out)
		assertNoIdentifiers(t, out)
		return w.Code, out, w.Header()
	}
	must := func(method, path string, body any, token, rev string) resource.Object {
		t.Helper()
		code, o, _ := call(method, path, body, token, rev)
		if code < 200 || code > 299 {
			t.Fatalf("%s %s: %d %v", method, path, code, o)
		}
		return o
	}
	must("POST", "/api/auth/v1/admin/login", resource.Object{"email": "resources@example.com", "password": "resource-test-password"}, "", "")
	users := []string{}
	for _, name := range []string{"a", "b"} {
		id := resource.ID()
		if _, err = pool.Exec(ctx, `INSERT INTO users(id,name,email) VALUES($1,$2,$3)`, id, name, name+"@example.com"); err != nil {
			t.Fatal(err)
		}
		h := sha256.Sum256([]byte(name))
		if _, err = pool.Exec(ctx, `INSERT INTO oauth_tokens(user_id,client_id,access_token_hash,refresh_token_hash,access_expires_at,refresh_expires_at) VALUES($1,'test',$2,$3,now()+interval '1 hour',now()+interval '2 hours')`, id, hex.EncodeToString(h[:]), name); err != nil {
			t.Fatal(err)
		}
		users = append(users, id)
	}
	t.Run("平台托管连接器下线", func(t *testing.T) {
		id := resource.ID()
		key := must("POST", "/api/v1/api-keys", resource.Object{"name": "知识库 MCP 测试", "scopes": []string{"mcp:invoke"}}, "a", "").String("api_key")
		for _, route := range []struct{ method, path, token string }{
			{"GET", "/api/admin/v1/connectors", ""},
			{"POST", "/api/admin/v1/connectors", ""},
			{"GET", "/api/admin/v1/connector-authorizations/" + id, ""},
			{"GET", "/api/admin/v1/resources/connector/" + id + "/grants", ""},
			{"GET", "/api/v1/connectors", "a"},
			{"POST", "/api/v1/connectors", "a"},
			{"GET", "/api/v1/connectors/tags", "a"},
			{"GET", "/api/v1/connector-authorizations/" + id, "a"},
			{"GET", "/oauth/connectors/" + id + "/callback", ""},
			{"POST", "/mcp/connectors/" + id, ""},
			{"POST", "/mcp/connectors/" + id + "/credentials/" + resource.ID(), key},
		} {
			if code, _, _ := call(route.method, route.path, nil, route.token, ""); code != 404 {
				t.Errorf("%s %s: %d, want 404", route.method, route.path, code)
			}
		}
		init := resource.Object{"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": resource.Object{"protocolVersion": "2025-11-25"}}
		if out := must("POST", "/mcp/kb", init, key, ""); out["result"] == nil {
			t.Fatalf("知识库 MCP 初始化失败: %v", out)
		}
		kbID := "c7b5d0e2-4a1f-4f3e-9b2a-0d6e8c5f1a73"
		resolved := must("POST", "/api/v1/resources/resolve", resource.Object{"connector_ids": []string{kbID}}, "a", "")
		if connectors := resolved["connectors"].([]any); len(connectors) != 1 {
			t.Fatalf("知识库 MCP 配置缺失: %v", resolved)
		}
	})
	t.Run("端点桥接路由", func(t *testing.T) { testEndpointBridge(t, handler) })
	t.Run("用户模型与批量分享", func(t *testing.T) { testModelSharing(t, pool, handler, users) })
	t.Run("独立资源目录", func(t *testing.T) {
		for _, kind := range []string{"settings", "models", "skills"} {
			path := "/api/v1/" + kind
			if code, _, _ := call("GET", path, nil, "", ""); code != 401 {
				t.Fatalf("%s 未校验 Agent 身份: %d", path, code)
			}
			code, out, headers := call("GET", path, nil, "a", "")
			fields := 5
			if kind == "settings" {
				fields = 2
			}
			if kind == "models" {
				fields = 6
				gateway := out["model_gateway"].(map[string]any)
				if gateway["base_url"] != "http://localhost:8080/v1" || gateway["authentication"] != "api_key" {
					t.Fatalf("模型代理配置缺失: %v", out)
				}
			}
			if code != 200 || len(out) != fields || out[kind] == nil || out.String("version") == "" {
				t.Fatalf("%s 包含无关资源或缺少目录: %d %v", path, code, out)
			}
			if kind != "settings" && len(out[kind].([]any)) != 0 {
				t.Fatalf("初始目录应为空数组: %v", out)
			}
			req := httptest.NewRequest("GET", path, nil)
			req.Header.Set("Authorization", "Bearer a")
			req.Header.Set("If-None-Match", headers.Get("ETag"))
			w := httptest.NewRecorder()
			handler.ServeHTTP(w, req)
			if w.Code != 304 || w.Body.Len() != 0 {
				t.Fatalf("%s 未命中独立缓存: %d %s", path, w.Code, w.Body.String())
			}
		}
		if code, _, _ := call("GET", "/api/v1/config", nil, "a", ""); code != 404 {
			t.Fatalf("整体配置入口仍然可用: %d", code)
		}
	})
	t.Run("资源读取失败隔离", func(t *testing.T) {
		if _, err := pool.Exec(ctx, `ALTER TABLE connectors RENAME TO unavailable_connectors`); err != nil {
			t.Fatal(err)
		}
		defer func() {
			if _, err := pool.Exec(ctx, `ALTER TABLE unavailable_connectors RENAME TO connectors`); err != nil {
				t.Fatal(err)
			}
		}()
		for _, kind := range []string{"settings", "models", "skills"} {
			const want = http.StatusOK
			if code, _, _ := call("GET", "/api/v1/"+kind, nil, "a", ""); code != want {
				t.Fatalf("%s 读取状态 = %d，预期 %d", kind, code, want)
			}
		}
	})
	t.Run("提交失败不得返回成功", func(t *testing.T) {
		if _, err := pool.Exec(ctx, `
CREATE FUNCTION reject_test_tag() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.name='提交失败测试' THEN RAISE EXCEPTION '测试事务提交失败'; END IF;
 RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER reject_test_tag AFTER INSERT ON tags
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION reject_test_tag();`); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			if _, err := pool.Exec(ctx, `DROP TRIGGER reject_test_tag ON tags; DROP FUNCTION reject_test_tag()`); err != nil {
				t.Error(err)
			}
		})
		if code, _, _ := call("POST", "/api/admin/v1/tags", resource.Object{"name": "提交失败测试"}, "", ""); code != 500 {
			t.Fatalf("提交失败应返回 500: %d", code)
		}
		var count int
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM tags WHERE name='提交失败测试'`).Scan(&count); err != nil || count != 0 {
			t.Fatalf("失败事务不应留下数据: count=%d err=%v", count, err)
		}
	})
	grantA := []resource.Object{{"user_id": users[0], "usage_requirement": "optional"}}
	for _, path := range []string{"/api/v1/rules", "/api/v1/experts", "/api/v1/environments"} {
		if status, _, _ := call("GET", path, nil, "a", ""); status != http.StatusNotFound {
			t.Fatalf("已下线接口 %s 返回 %d", path, status)
		}
	}
	tag := must("POST", "/api/admin/v1/tags", resource.Object{"name": "测试标签"}, "", "")
	var archive bytes.Buffer
	z := zip.NewWriter(&archive)
	f, _ := z.Create("review/SKILL.md")
	_, _ = f.Write([]byte("---\nname: review\ndescription: Review code\n---\n原始正文\n"))
	f, _ = z.Create("review/scripts/check.sh")
	_, _ = f.Write([]byte("echo check"))
	_ = z.Close()
	var form bytes.Buffer
	mp := multipart.NewWriter(&form)
	part, _ := mp.CreateFormFile("package", "review.zip")
	_, _ = part.Write(archive.Bytes())
	meta, _ := json.Marshal(resource.Object{"grants": []any{}, "tag_ids": []string{tag.String("id")}})
	_ = mp.WriteField("metadata", string(meta))
	_ = mp.Close()
	req := httptest.NewRequest("POST", "/api/admin/v1/skills", &form)
	req.Header.Set("Content-Type", mp.FormDataContentType())
	req.AddCookie(cookie)
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, req)
	if w.Code != 200 {
		t.Fatalf("技能上传失败: %d %s", w.Code, w.Body.String())
	}
	var skill resource.Object
	_ = json.Unmarshal(w.Body.Bytes(), &skill)
	if _, err = pool.Exec(ctx, `UPDATE skills SET package_sha256=$2 WHERE id=$1`, skill.String("id"), strings.Repeat("0", 64)); err != nil {
		t.Fatal(err)
	}
	for _, suffix := range []string{"/package", "/manifest"} {
		if code, _, _ := call("GET", "/api/admin/v1/skills/"+skill.String("id")+suffix, nil, "", ""); code != 502 {
			t.Fatalf("损坏技能不得下载或编辑: %s: %d", suffix, code)
		}
	}
	if _, err = pool.Exec(ctx, `UPDATE skills SET package_sha256=$2 WHERE id=$1`, skill.String("id"), skill.String("package_sha256")); err != nil {
		t.Fatal(err)
	}

	if code, _, _ := call("GET", "/api/v1/skills/"+skill.String("id")+"/package", nil, "a", ""); code != 404 {
		t.Fatalf("未授权技能可独立下载: %d", code)
	}
	skill = must("PUT", "/api/admin/v1/skills/"+skill.String("id"), resource.Object{"name": "review", "description": "New description", "content": "更新正文", "tag_ids": []string{tag.String("id")}}, "", `"1"`)
	manifest := must("GET", "/api/admin/v1/skills/"+skill.String("id")+"/manifest", nil, "", "")
	if manifest.String("content") != "更新正文" {
		t.Fatal("包正文未更新")
	}
	must("PUT", "/api/admin/v1/resources/skill/"+skill.String("id")+"/grants", resource.Object{"grants": grantA}, "", `"2"`)
	skills := must("GET", "/api/v1/skills", nil, "a", "")
	if items := skills["skills"].([]any); len(items) != 1 {
		t.Fatalf("技能目录缺失授权项: %v", skills)
	} else {
		item := items[0].(map[string]any)
		if item["id"] != skill.String("id") || item["package_sha256"] != skill.String("package_sha256") || len(item["tags"].([]any)) != 1 || !strings.Contains(item["download_path"].(string), skill.String("package_sha256")) {
			t.Fatalf("技能目录元数据缺失: %v", item)
		}
	}
	contentPath := "/api/v1/skills/" + skill.String("id") + "/content"
	content := must("GET", contentPath, nil, "a", "")
	if content.String("content") != "更新正文" || content.String("package_sha256") != skill.String("package_sha256") || content.Int("file_count") != 2 {
		t.Fatal("技能正文与同版本安装包元数据未下发")
	}
	adminManifest := must("GET", "/api/admin/v1/skills/"+skill.String("id")+"/manifest?files=1", nil, "", "")
	if got := resource.Strings(adminManifest["files"]); !slices.Equal(got, []string{"SKILL.md", "scripts/check.sh"}) {
		t.Fatalf("后台文件清单不完整: %v", got)
	}
	preview := "/api/v1/skills/" + skill.String("id") + "/preview"
	index := must("GET", preview, nil, "a", "")
	files := map[string]string{}
	for _, item := range index["files"].([]any) {
		file := item.(map[string]any)
		files[file["path"].(string)] = file["language"].(string)
	}
	if len(files) != 2 || files["SKILL.md"] != "markdown" || files["scripts/check.sh"] != "bash" {
		t.Fatalf("客户端文件清单不完整: %v", files)
	}
	scriptPath := preview + "?path=scripts%2Fcheck.sh"
	script := must("GET", scriptPath+"&version="+index.String("version"), nil, "a", "")
	if script.String("content") != "echo check" {
		t.Fatalf("技能包附带脚本丢失: %v", script)
	}
	if code, _, _ := call("GET", scriptPath+"&version=0", nil, "a", ""); code != http.StatusPreconditionFailed {
		t.Fatalf("技能包版本不匹配时仍返回内容: %d", code)
	}
	for _, path := range []string{preview, scriptPath} {
		if code, _, _ := call("GET", path, nil, "b", ""); code != 404 {
			t.Fatalf("未授权用户可访问技能包预览: %d", code)
		}
	}

	if code, _, _ := call("GET", contentPath, nil, "b", ""); code != 404 {
		t.Fatalf("未授权用户读取技能正文: %d", code)
	}
	must("PUT", "/api/admin/v1/resources/skill/"+skill.String("id")+"/grants", resource.Object{"grants": []any{}}, "", `"3"`)
	if code, _, _ := call("GET", contentPath, nil, "a", ""); code != 404 {
		t.Fatalf("已撤权用户仍能读取技能正文: %d", code)
	}

	if code, _, _ := call("GET", scriptPath, nil, "a", ""); code != 404 {
		t.Fatalf("撤权后用户仍能读取脚本: %d", code)
	}

	if revoked := must("GET", "/api/v1/skills", nil, "a", ""); len(revoked["skills"].([]any)) != 0 || revoked.String("version") == skills.String("version") {
		t.Fatal("技能撤权后目录及版本未更新")
	}
	t.Run("技能目录译文不改安装包", func(t *testing.T) {
		path := "/api/admin/v1/skills/" + skill.String("id")
		before := must("GET", path, nil, "", "")
		updated := must("PUT", path, resource.Object{
			"name": before["name"], "description": before["description"],
			"name_i18n":        resource.Object{"zh-CN": "代码审查"},
			"description_i18n": resource.Object{"zh-CN": "检查代码的正确性与质量。"},
		}, "", fmt.Sprintf(`"%d"`, before.Int("revision")))
		if updated.String("package_sha256") != before.String("package_sha256") || updated.String("name") != "review" {
			t.Fatalf("目录译文改变了原技能包: %v", updated)
		}
		if labels, ok := updated["name_i18n"].(map[string]any); !ok || labels["zh-CN"] != "代码审查" {
			t.Fatalf("缺少目录译文: %v", updated)
		}
	})
	t.Run("资源授权返回用户信息", func(t *testing.T) {
		for kind, item := range map[string]resource.Object{"skill": skill} {
			t.Run(kind, func(t *testing.T) {
				id := resource.ID()
				if _, err := pool.Exec(ctx, `INSERT INTO resource_access_grants(id,resource_type,resource_id,user_id,access_level,granted_by_user_id) VALUES($1,$2,$3,$4,'read_only',$4)`, id, kind, item.String("id"), users[1]); err != nil {
					t.Fatal(err)
				}
				t.Cleanup(func() { _, _ = pool.Exec(ctx, `DELETE FROM resource_access_grants WHERE id=$1`, id) })
				for _, path := range []string{
					"/api/admin/v1/" + kind + "s/" + item.String("id"),
					"/api/admin/v1/resources/" + kind + "/" + item.String("id") + "/grants",
				} {
					out := must("GET", path, nil, "", "")
					found := false
					for _, raw := range out["grants"].([]any) {
						grant := raw.(map[string]any)
						if grant["user_id"] == users[1] {
							assertShareUser(t, grant["user"], users[1], "b", "b@example.com")
							found = true
						}
					}
					if !found {
						t.Fatalf("授权用户缺失: %v", out)
					}
				}
			})
		}
	})
	t.Run("个人资源创作与分享", func(t *testing.T) { testPersonalResources(t, pool, handler, users) })

	t.Run("模型配置接口", func(t *testing.T) { testModelConfiguration(t, pool, handler, cookie) })

	t.Run("直接计费下的模型权限", func(t *testing.T) {
		must := func(method, path string, body any, token, revision string) resource.Object {
			t.Helper()
			code, out, _ := call(method, path, body, token, revision)
			if code < 200 || code > 299 {
				t.Fatalf("%s %s: %d %v", method, path, code, out)
			}
			return out
		}
		exec := func(query string, args ...any) {
			t.Helper()
			if _, err := pool.Exec(ctx, query, args...); err != nil {
				t.Fatal(err)
			}
		}
		var originalPolicy []byte
		if err := pool.QueryRow(ctx, `SELECT value FROM settings WHERE key='billing'`).Scan(&originalPolicy); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			exec(`UPDATE settings SET value=$1 WHERE key='billing'`, originalPolicy)
			exec(`UPDATE users SET role='user' WHERE id=$1`, users[0])
		})
		exec(`UPDATE settings SET value=value || '{"charging_mode":"local","enabled":true}' WHERE key='billing'`)
		input := resource.Object{"model_id": "local-billing-access-test", "display_name": "本地计费访问测试", "protocol": "openai_chat_completions", "base_url": "https://example.com/v1", "api_key": "test", "advanced_config": resource.Object{"context_window_tokens": 1000, "max_output_tokens": 100}, "credit_multiplier": 1, "authorization": resource.Object{"all_users": true}}
		systemModel := must("POST", "/api/admin/v1/models", input, "", "")
		t.Cleanup(func() {
			exec(`DELETE FROM resource_access_grants WHERE resource_type='model' AND resource_id=$1`, systemModel.String("id"))
		})
		personalModel := must("POST", "/api/v1/models", input, "a", "")

		exec(`UPDATE users SET role='admin' WHERE id=$1`, users[0])
		must("POST", "/api/v1/resources/shares", resource.ShareInput{Resources: []resource.ShareResource{{Type: "model", ID: personalModel.String("id")}}, UserIDs: []string{users[1]}}, "a", "")
		must("GET", "/api/v1/models/"+personalModel.String("id"), nil, "a", "")
		must("GET", "/api/admin/v1/billing/settings", nil, "", "")

		found := false
		for _, raw := range must("GET", "/api/v1/models", nil, "a", "")["models"].([]any) {
			found = found || raw.(map[string]any)["id"] == systemModel.String("id")
		}
		if !found {
			t.Fatal("本地计费用户缺少已授权的系统模型")
		}
	})

	// 在已有业务数据的测试库验证完整回滚，再重新初始化。
	for _, migration := range slices.Backward(migrations) {
		path := strings.TrimSuffix(migration, ".up.sql") + ".down.sql"
		down, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = pool.Exec(ctx, string(down)); err != nil {
			t.Fatal(err)
		}
	}
	var remaining int
	// The vector extension is deliberately left installed on rollback.
	if err = pool.QueryRow(ctx, `
		WITH objects(catalog, oid) AS (
			SELECT 'pg_class'::regclass, oid FROM pg_class WHERE relnamespace = $1::regnamespace
			UNION ALL
			SELECT 'pg_proc'::regclass, oid FROM pg_proc WHERE pronamespace = $1::regnamespace
		)
		SELECT count(*) FROM objects o
		WHERE NOT EXISTS (SELECT 1 FROM pg_depend d
			WHERE d.classid = o.catalog AND d.objid = o.oid
			AND d.refclassid = 'pg_extension'::regclass AND d.deptype = 'e')
	`, schema).Scan(&remaining); err != nil || remaining != 0 {
		t.Fatalf("回滚后仍有数据库对象: %d %v", remaining, err)
	}
	for _, path := range migrations {
		up, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = pool.Exec(ctx, string(up)); err != nil {
			t.Fatal(err)
		}
	}
	var tables int
	if err = pool.QueryRow(ctx, `SELECT count(*) FROM information_schema.tables WHERE table_schema=$1 AND table_name IN('oauth_tokens','oauth_login_states','api_keys','connectors')`, schema).Scan(&tables); err != nil || tables != 4 {
		t.Fatal("重新初始化缺少必要表")
	}
}

func assertNoIdentifiers(t *testing.T, value any) {
	t.Helper()
	switch v := value.(type) {
	case resource.Object:
		assertNoIdentifiers(t, map[string]any(v))
	case map[string]any:
		if _, credential := v["header_names"]; credential {
			if _, exists := v["user_id"]; exists {
				t.Fatal("凭证响应不应返回 user_id")
			}
			if _, exists := v["user"]; !exists {
				t.Fatal("凭证响应缺少 user 字段")
			}
		}
		for key, child := range v {
			if key == "identifier" || key == "provider_identifier" || key == "owner_user_id" || key == "owner_name" || key == "tools_path" {
				t.Fatalf("API 响应不应暴露内部字段 %s", key)
			}
			assertNoIdentifiers(t, child)
		}
	case []any:
		for _, child := range v {
			assertNoIdentifiers(t, child)
		}
	}
}
