package app

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"aibertai.local/backend/internal/billing"
	"aibertai.local/backend/internal/config"
	"aibertai.local/backend/internal/resource"
	"aibertai.local/backend/internal/rootgroup"
	"github.com/jackc/pgx/v5/pgxpool"
)

func TestBillingIntegration(t *testing.T) {
	dsn := os.Getenv("MONKEYAI_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("需要 PostgreSQL 与 RustFS 测试环境")
	}
	ctx := t.Context()
	root, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	schema := "test_billing_http_" + strings.ReplaceAll(resource.ID(), "-", "")
	if _, err = root.Exec(ctx, "CREATE SCHEMA "+schema); err != nil {
		t.Fatal(err)
	}
	cfg, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		t.Fatal(err)
	}
	cfg.ConnConfig.RuntimeParams["search_path"] = schema
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		pool.Close()
		_, _ = root.Exec(context.Background(), "DROP SCHEMA "+schema+" CASCADE")
		root.Close()
	})
	paths, _ := filepath.Glob("../../migrations/*.up.sql")
	for _, path := range paths {
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = pool.Exec(ctx, string(data)); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("MONKEYAI_MCP_ALLOWED_CIDRS", "127.0.0.0/8")
	handler, err := newMemberTestHandler(ctx, slog.New(slog.NewTextHandler(io.Discard, nil)), pool, config.Config{PublicURL: "http://localhost:8080", InitialAdminName: "计费测试", InitialAdminEmail: "billing-http@example.com", InitialAdminPassword: "billing-test-password"})
	if err != nil {
		t.Fatal(err)
	}
	var cookie *http.Cookie
	call := func(method, path string, body any, token, key string, extra ...http.Header) (int, resource.Object, http.Header) {
		t.Helper()
		raw, _ := json.Marshal(body)
		r := httptest.NewRequest(method, path, bytes.NewReader(raw))
		r.Header.Set("Content-Type", "application/json")
		if cookie != nil {
			r.AddCookie(cookie)
		}
		if token == "" && strings.HasPrefix(path, "/api/v1/") {
			token = "billing-oauth-test"
		}
		if token != "" {
			r.Header.Set("Authorization", "Bearer "+token)
		}
		if key != "" {
			r.Header.Set("Idempotency-Key", key)
		}
		for _, headers := range extra {
			for name, values := range headers {
				for _, value := range values {
					r.Header.Add(name, value)
				}
			}
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if path == "/api/auth/v1/admin/login" && len(w.Result().Cookies()) > 0 {
			cookie = w.Result().Cookies()[0]
		}
		out := resource.Object{}
		_ = json.Unmarshal(w.Body.Bytes(), &out)
		return w.Code, out, w.Header()
	}
	must := func(method, path string, body any, token string) resource.Object {
		t.Helper()
		code, out, _ := call(method, path, body, token, "")
		if code < 200 || code >= 300 {
			t.Fatalf("%s %s: %d %v", method, path, code, out)
		}
		return out
	}
	if code, _, _ := call("GET", "/api/admin/v1/billing/settings", nil, "", ""); code != 401 {
		t.Fatalf("匿名管理接口: %d", code)
	}
	for _, path := range []string{"realtime", "models", "tasks", "history"} {
		if code, _, _ := call("GET", "/api/admin/v1/statistics/"+path, nil, "", ""); code != 401 {
			t.Fatalf("匿名统计接口 %s: %d", path, code)
		}
	}

	must("POST", "/api/auth/v1/admin/login", resource.Object{"email": "billing-http@example.com", "password": "billing-test-password"}, "")
	if code, _, _ := call("POST", "/api/admin/v1/identifiers", resource.Object{"count": 1}, "", ""); code != 404 {
		t.Fatalf("不应注册标识分配接口: %d", code)
	}
	var user string
	if err = pool.QueryRow(ctx, `SELECT id FROM users WHERE email='billing-http@example.com'`).Scan(&user); err != nil {
		t.Fatal(err)
	}
	groups := must("GET", "/api/admin/v1/groups", nil, "")
	if len(groups["groups"].([]any)) != 1 || resource.Object(groups["groups"].([]any)[0].(map[string]any)).String("id") != rootgroup.ID {
		t.Fatal("启动应用应返回虚拟根分组")
	}
	rootMembers := resource.Object(groups["groups"].([]any)[0].(map[string]any))["member_ids"].([]any)
	if len(rootMembers) != 1 || rootMembers[0] != user {
		t.Fatalf("新用户应直属根分组: %v", rootMembers)
	}
	quotas := must("GET", "/api/admin/v1/billing/quotas", nil, "")
	team := resource.Object(quotas["groups"].([]any)[0].(map[string]any))
	if team.String("id") != rootgroup.ID || team["parent_id"] != nil {
		t.Fatalf("团队额度根节点: %v", team)
	}
	must("PUT", "/api/admin/v1/billing/quotas", resource.Object{"revision": quotas.Int("revision"), "changes": []resource.Object{{"subject_type": "group", "id": rootgroup.ID, "credits": "12345"}}}, "")
	updated := must("GET", "/api/admin/v1/billing/quotas", nil, "")
	defaultUser := resource.Object(updated["users"].([]any)[0].(map[string]any))
	if defaultUser.String("effective_credits") != "12345" || len(defaultUser["group_ids"].([]any)) != 1 || defaultUser["group_ids"].([]any)[0] != rootgroup.ID {
		t.Fatalf("新用户应归属根分组并继承团队额度: %v", defaultUser)
	}
	top := must("POST", "/api/admin/v1/groups", resource.Object{"name": "研发", "parent_id": nil}, "")
	if top["parent_id"] != rootgroup.ID {
		t.Fatalf("顶层分组回包父级不为虚拟根: %v", top)
	}
	for _, path := range []string{"/api/admin/v1/resources/authorization-subjects", "/api/admin/v1/models/authorization-subjects"} {
		subjects := must("GET", path, nil, "")
		items := subjects["groups"].([]any)
		if len(items) != 2 {
			t.Fatalf("授权对象未返回根节点与顶层分组: %s %v", path, items)
		}
		var foundRoot, foundTop bool
		for _, raw := range items {
			item := resource.Object(raw.(map[string]any))
			foundRoot = foundRoot || item.String("id") == rootgroup.ID && item["parent_id"] == nil
			foundTop = foundTop || item.String("id") == top.String("id") && item["parent_id"] == rootgroup.ID
		}
		if !foundRoot || !foundTop {
			t.Fatalf("授权对象分组树不正确: %s %v", path, items)
		}
		subjectUser := resource.Object(subjects["users"].([]any)[0].(map[string]any))
		if subjectUser.String("group_id") != rootgroup.ID {
			t.Fatalf("新用户授权对象应归属根分组: %s %v", path, subjectUser)
		}
	}
	var storedParent *string
	if err = pool.QueryRow(ctx, `SELECT parent_id FROM groups WHERE id=$1`, top.String("id")).Scan(&storedParent); err != nil || storedParent != nil {
		t.Fatalf("顶层分组入库父级应为 null: %v, %v", storedParent, err)
	}
	must("PATCH", "/api/admin/v1/groups/"+top.String("id"), resource.Object{"name": "研发组"}, "")
	must("PUT", "/api/admin/v1/groups/"+top.String("id")+"/members", resource.Object{"member_ids": []string{user}}, "")
	updated = must("PUT", "/api/admin/v1/billing/quotas", resource.Object{"revision": updated.Int("revision"), "changes": []resource.Object{{"subject_type": "group", "id": top.String("id"), "credits": "50000"}}}, "")
	member := resource.Object(updated["users"].([]any)[0].(map[string]any))
	if member.String("effective_credits") != "50000.000000" || len(member["group_ids"].([]any)) != 1 || member["group_ids"].([]any)[0] != top.String("id") {
		t.Fatalf("分组成员应自动继承额度: %v", member)
	}
	if code, _, _ := call("PUT", "/api/admin/v1/users/"+user+"/billing-group", resource.Object{"group_id": top.String("id")}, "", ""); code != 404 {
		t.Fatalf("不应再注册独立计费归属接口: %d", code)
	}
	must("DELETE", "/api/admin/v1/groups/"+top.String("id"), nil, "")
	updated = must("GET", "/api/admin/v1/billing/quotas", nil, "")
	member = resource.Object(updated["users"].([]any)[0].(map[string]any))
	if member.String("effective_credits") != "12345" || len(member["group_ids"].([]any)) != 1 || member["group_ids"].([]any)[0] != rootgroup.ID {
		t.Fatalf("删除分组后应恢复团队额度: %v", member)
	}
	hash := sha256.Sum256([]byte("billing-oauth-test"))
	if _, err = pool.Exec(ctx, `INSERT INTO oauth_tokens(user_id,client_id,access_token_hash,refresh_token_hash,access_expires_at,refresh_expires_at) VALUES($1,'test',$2,'billing-refresh',now()+interval '1 hour',now()+interval '2 hours')`, user, hex.EncodeToString(hash[:])); err != nil {
		t.Fatal(err)
	}

	key := must("POST", "/api/v1/api-keys", resource.Object{"name": "计费调用", "scopes": []string{"model:invoke", "mcp:invoke"}}, "").String("api_key")
	settings := must("GET", "/api/admin/v1/billing/settings", nil, "")
	revision := resource.Object(settings["policy"].(map[string]any)).Int("revision")
	must("PATCH", "/api/admin/v1/billing/settings/mode", resource.Object{"revision": revision, "charging_mode": "local", "enabled": true}, "")
	if code, _, _ := call("PATCH", "/api/admin/v1/billing/settings/cycle", resource.Object{"revision": revision, "quota_refresh_cycle": "daily"}, "", ""); code != 409 {
		t.Fatalf("旧版本应拒绝: %d", code)
	}
	var requests atomic.Int64
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		var body resource.Object
		_ = json.NewDecoder(r.Body).Decode(&body)
		if value, ok := body["max_completion_tokens"]; ok && value != float64(2000) {
			t.Errorf("客户端输出参数被修改: %v", body)
		}
		if requests.Load() == 1 {
			for _, field := range []string{"max_tokens", "max_completion_tokens", "max_output_tokens"} {
				if _, ok := body[field]; ok {
					t.Errorf("代理不应补充输出参数 %s: %v", field, body)
				}
			}
		}
		if body.String("model") != "billing-model" {
			t.Errorf("上游模型名错误: %v", body)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"id":"upstream-reused-id","usage":{"prompt_tokens":10000,"completion_tokens":2000,"prompt_tokens_details":{"cached_tokens":4000}}}`)
	}))
	defer upstream.Close()
	model := must("POST", "/api/admin/v1/models", resource.Object{"model_id": "billing-model", "display_name": "计费模型", "protocol": "openai_chat_completions", "base_url": upstream.URL, "api_key": "test-key", "advanced_config": resource.Object{"context_window_tokens": 20000, "max_output_tokens": 2000}, "credit_multiplier": 1, "authorization": resource.Object{"user_ids": []string{user}, "group_ids": []string{}}}, "")
	catalog := must("GET", "/api/v1/models", nil, "")["models"].([]any)
	if len(catalog) != 1 {
		t.Fatalf("模型目录错误: %v", catalog)
	}
	agentModel := resource.Object(catalog[0].(map[string]any))
	body := resource.Object{"model": agentModel.String("model"), "messages": []resource.Object{{"role": "user", "content": "测试"}}}
	// Model invocation can arrive before the desktop's separate session report.
	// The real gateway and billing database must preserve the exact session ID.
	taskID := resource.ID()
	sessionHeaders := http.Header{"X-Mai-Session-Id": {taskID}, "X-Mai-Session-Attribution": {"optional"}}
	code, out, headers := call("POST", "/v1/chat/completions", body, key, "http-call-1", sessionHeaders)
	if code != 200 {
		t.Fatalf("模型调用: %d %v", code, out)
	}
	waitCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if err = handler.(*applicationHandler).proxy.Wait(waitCtx); err != nil {
		t.Fatal(err)
	}
	transaction := headers.Get("X-Billing-Transaction-ID")
	detail := must("GET", "/api/admin/v1/billing/transactions/"+transaction, nil, "")
	if detail.String("status") != "settled" || detail.String("amount") != "1.480000" {
		t.Fatalf("结算错误: %v", detail)
	}
	var recordedModel, recordedSession, chargedSession, owner string
	if err := pool.QueryRow(ctx, `SELECT m.model_id, m.session_id, b.session_id, s.owner_user_id
FROM model_calls m JOIN billing_transactions b ON b.id=m.id JOIN sessions s ON s.id=m.session_id
WHERE m.id=$1`, transaction).Scan(&recordedModel, &recordedSession, &chargedSession, &owner); err != nil ||
		recordedModel != model.String("id") || recordedSession != taskID || chargedSession != taskID || owner != user {
		t.Fatalf("模型调用或结算未关联所属用户的会话: %s, %s, %s, %s, %v", recordedModel, recordedSession, chargedSession, owner, err)
	}
	body["model"] = model.String("id")
	if code, _, _ := call("POST", "/v1/chat/completions", body, key, "http-call-1", sessionHeaders); code != 409 || requests.Load() != 1 {
		t.Fatalf("重复执行: %d %d", code, requests.Load())
	}
	must("POST", "/api/admin/v1/billing/transactions/"+transaction+"/refund", resource.Object{"reason": "验证退款"}, "")
	must("POST", "/api/admin/v1/billing/transactions/"+transaction+"/refund", resource.Object{"reason": "验证退款"}, "")
	summary := must("GET", "/api/admin/v1/billing/summary", nil, "")
	if summary.String("charges") != "1.480000" || summary.String("refunds") != "1.480000" {
		t.Fatalf("退款重复或丢失: %v", summary)
	}
	accountPath := "/api/admin/v1/billing/accounts/" + user
	accountVersion := func() any {
		t.Helper()
		return must("GET", accountPath, nil, "")["account"].(map[string]any)["version"]
	}
	currentBalance, err := handler.(*applicationHandler).billing.Account(ctx, user)
	if err != nil {
		t.Fatal(err)
	}
	one, err := billing.ParseAmount("1")
	if err != nil {
		t.Fatal(err)
	}
	must("POST", accountPath+"/adjustments", resource.Object{"delta": (one - currentBalance.Balance).String(), "reason": "验证零头可用", "version": accountVersion()}, "")
	code, out, headers = call("POST", "/v1/chat/completions", body, key, "small-balance")
	if code != 200 || requests.Load() != 2 {
		t.Fatalf("剩余正积分应允许调用: %d %v %d", code, out, requests.Load())
	}
	overdraftCtx, overdraftCancel := context.WithTimeout(ctx, 5*time.Second)
	defer overdraftCancel()
	if err = handler.(*applicationHandler).proxy.Wait(overdraftCtx); err != nil {
		t.Fatal(err)
	}
	overdraftTransaction := headers.Get("X-Billing-Transaction-ID")
	detail = must("GET", "/api/admin/v1/billing/transactions/"+overdraftTransaction, nil, "")
	if detail.String("status") != "settled" || detail.String("amount") != "1.480000" {
		t.Fatalf("扣负交易应正常结算: %v", detail)
	}
	account := resource.Object(must("GET", accountPath, nil, "")["account"].(map[string]any))
	if account.String("balance") != "-0.48" || account.String("available") != "-0.48" || account.String("frozen") != "0" {
		t.Fatalf("应展示真实负余额: %v", account)
	}
	if code, _, _ := call("POST", "/v1/chat/completions", body, key, ""); code != 402 || requests.Load() != 2 {
		t.Fatalf("负余额不应继续调用上游: %d %d", code, requests.Load())
	}
	must("POST", "/api/admin/v1/billing/transactions/"+overdraftTransaction+"/refund", resource.Object{"reason": "验证负余额退款"}, "")
	account = resource.Object(must("GET", accountPath, nil, "")["account"].(map[string]any))
	if account.String("balance") != "1" {
		t.Fatalf("退款应恢复负余额: %v", account)
	}
	must("GET", "/api/admin/v1/billing/entries?user=计费&category=model&page_size=1", nil, "")
	reconciliation := must("GET", "/api/admin/v1/billing/reconciliation", nil, "")
	if len(reconciliation["differences"].([]any)) != 0 {
		t.Fatalf("账目不平: %v", reconciliation)
	}
	// MCP 通过真实鉴权、目录和工具执行入口验证成功收费、业务失败不收费。
	adjustment := resource.Object{"delta": "100", "reason": "工具测试", "version": accountVersion()}
	adjustPath := "/api/admin/v1/billing/accounts/" + user + "/adjustments"
	adjusted := must("POST", adjustPath, adjustment, "")
	retried := must("POST", adjustPath, adjustment, "")
	if adjusted["account"].(map[string]any)["balance"] != retried["account"].(map[string]any)["balance"] {
		t.Fatal("同一账户版本重试不应重复调整余额")
	}
	adjustment["delta"] = "200"
	if code, _, _ := call("POST", adjustPath, adjustment, "", ""); code != 409 {
		t.Fatalf("同一账户版本提交不同调整内容应冲突: %d", code)
	}
	if adjusted["account"].(map[string]any)["version"] == adjustment["version"] {
		t.Fatal("记账后账户版本应变化")
	}
	if code, _, _ := call("POST", adjustPath, resource.Object{"delta": "100", "reason": "缺少版本"}, "", ""); code != 400 {
		t.Fatalf("缺少账户版本应拒绝: %d", code)
	}
	if code, _, _ := call("POST", adjustPath, resource.Object{"delta": "100", "reason": "过期版本", "version": "stale"}, "", ""); code != 412 {
		t.Fatalf("过期账户版本应拒绝: %d", code)
	}
	// 余额回到原值后，新的账本版本仍应允许相同内容的下一次调整。
	must("POST", adjustPath, resource.Object{"delta": "-100", "reason": "恢复余额", "version": accountVersion()}, "")
	adjustment["delta"] = "100"
	adjustment["version"] = accountVersion()
	type adjustmentResult struct {
		status int
		body   resource.Object
	}
	results := make(chan adjustmentResult, 2)
	for range 2 {
		go func() {
			status, body, _ := call("POST", adjustPath, adjustment, "", "")
			results <- adjustmentResult{status, body}
		}()
	}
	for range 2 {
		result := <-results
		if result.status != 200 {
			t.Fatalf("并发重试调整失败: %d %v", result.status, result.body)
		}
		if result.body["account"].(map[string]any)["balance"] != adjusted["account"].(map[string]any)["balance"] {
			t.Fatal("新版本的相同内容并发提交应只记账一次")
		}
	}
	modelStats := must("GET", "/api/admin/v1/statistics/models/overview", nil, "")
	if modelStats["last_24h"].(map[string]any)["model_calls"].(float64) == 0 {
		t.Fatal("真实模型调用未进入统计")
	}
	for _, path := range []string{"realtime", "session-reporting/sessions/overview", "history"} {
		must("GET", "/api/admin/v1/statistics/"+path, nil, "")
	}
	savedCookie := cookie
	cookie = nil
	if code, _, _ := call("GET", "/api/admin/v1/statistics/models/overview", nil, "billing-oauth-test", ""); code != 401 {
		t.Fatalf("Agent token 不应获得管理统计: %d", code)
	}
	cookie = savedCookie

	t.Run("用户模型不计费", func(t *testing.T) {
		personal := must("POST", "/api/v1/models", resource.Object{"model_id": "billing-model", "display_name": "自定义模型", "protocol": "openai_chat_completions", "base_url": upstream.URL, "api_key": "test-key", "advanced_config": resource.Object{"context_window_tokens": 20000, "max_output_tokens": 2000}}, "")
		application := handler.(*applicationHandler)
		const mode = "local"
		if _, err := pool.Exec(ctx, `UPDATE settings SET value=value || jsonb_build_object('charging_mode',$1::text) WHERE key='billing'`, mode); err != nil {
			t.Fatal(err)
		}
		before, err := application.billing.Account(ctx, user)
		if err != nil {
			t.Fatal(err)
		}
		code, out, headers := call("POST", "/v1/chat/completions", resource.Object{"model": personal.String("id"), "messages": []resource.Object{{"role": "user", "content": "hi"}}, "max_completion_tokens": 2000}, key, "user-model-"+mode)
		if code != 200 {
			t.Fatalf("%s 用户模型调用失败: %d %v", mode, code, out)
		}
		waitCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		err = application.proxy.Wait(waitCtx)
		cancel()
		if err != nil {
			t.Fatal(err)
		}
		if headers.Get("X-Billing-Transaction-ID") != "" {
			t.Fatalf("%s 用户自建模型不应创建收费交易", mode)
		}
		after, err := application.billing.Account(ctx, user)
		if err != nil || after.Balance != before.Balance || after.Frozen != before.Frozen {
			t.Fatalf("%s 用户模型改变了积分: before=%+v after=%+v err=%v", mode, before, after, err)
		}
	})
}
