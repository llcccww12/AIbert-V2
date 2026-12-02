package agentconfig

import (
	"aibertai.local/backend/logging"
	"context"
	"errors"
	"log/slog"
	"maps"
	"net/http"
	"slices"
	"strings"

	"aibertai.local/backend/internal/agentconfig/sqlc"
	"aibertai.local/backend/internal/httpapi"
	"aibertai.local/backend/internal/identity"
	"aibertai.local/backend/internal/kb"
	"aibertai.local/backend/internal/mcp"
	"aibertai.local/backend/internal/resource"
	"aibertai.local/backend/internal/skill"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
)

type Resources struct {
	store     *resource.Store
	publicURL string
	mcp       *mcp.Service
	skills    *skill.Service
}

const knowledgeBaseConnectorID = "c7b5d0e2-4a1f-4f3e-9b2a-0d6e8c5f1a73"

func NewResources(store *resource.Store, publicURL string, skills *skill.Service) *Resources {
	return &Resources{store: store, publicURL: publicURL, skills: skills}
}

type catalog struct {
	skills, connectors map[string]resource.Object
	grants             map[string]bool
	connectorDTOs      map[string]resource.Object
}

func (r *Resources) load(ctx context.Context, q resource.Queryer, user, kind string) (catalog, error) {
	return r.loadSelected(ctx, q, user, kind, nil)
}

func (r *Resources) loadSelected(ctx context.Context, q resource.Queryer, user, kind string, ids []string) (catalog, error) {
	c := catalog{grants: map[string]bool{}, connectorDTOs: map[string]resource.Object{}}
	systemAccess, err := resource.CanUseSystem(ctx, q, user)
	if err != nil {
		return c, err
	}
	queries := sqlc.New(q)
	all := ids == nil
	targets := []struct {
		table string
		out   *map[string]resource.Object
		read  func(context.Context) ([][]byte, error)
	}{
		{"skills", &c.skills, func(ctx context.Context) ([][]byte, error) {
			return queries.CatalogSkills(ctx, sqlc.CatalogSkillsParams{AllResources: all, ResourceIds: ids})
		}},
		{"connectors", &c.connectors, func(ctx context.Context) ([][]byte, error) {
			if r.mcp == nil {
				return nil, nil
			}
			return queries.CatalogConnectors(ctx, sqlc.CatalogConnectorsParams{AllResources: all, ResourceIds: ids})
		}},
	}
	for _, t := range targets {
		if kind != "" && t.table != kind {
			continue
		}
		out, err := resource.DecodeObjects(t.read(ctx))
		if err != nil {
			return c, err
		}
		*t.out = map[string]resource.Object{}
		for _, o := range out {
			if !systemAccess && o.String("ownership_type") == "system" {
				continue
			}
			(*t.out)[o.String("id")] = o
		}
	}
	if user != "" && c.connectors != nil && (all || slices.Contains(ids, knowledgeBaseConnectorID)) {
		c.connectors[knowledgeBaseConnectorID] = knowledgeBaseConnector(user)
	}
	g, err := r.grants(ctx, q, user)
	if err != nil {
		return c, err
	}
	for _, o := range g {
		c.grants[o.String("kind")+":"+o.String("id")] = true
	}
	return c, nil
}

func (r *Resources) grants(ctx context.Context, q resource.Queryer, user string) ([]resource.Object, error) {
	return resource.DecodeObjects(sqlc.New(q).ListGrants(ctx, new(user)))
}

func (c catalog) allowed(kind string, o resource.Object, user string) bool {
	if o == nil {
		return false
	}
	if v, ok := o["enabled"].(bool); ok && !v {
		return false
	}
	return (o.String("ownership_type") == "user" && o.String("owner_user_id") == user) || c.grants[kind+":"+o.String("id")]
}
func skillDTO(o resource.Object) resource.Object {
	path := "/api/v1/skills/" + o.String("id") + "/package"
	return resource.Object{"id": o["id"], "name": o["name"], "description": o["description"], "name_i18n": o["name_i18n"], "description_i18n": o["description_i18n"], "package_size_bytes": o["package_size_bytes"], "package_sha256": o["package_sha256"], "file_count": o["file_count"], "updated_at": o["updated_at"], "download_path": path + "?sha256=" + o.String("package_sha256")}
}
func (r *Resources) connectorDTO(ctx context.Context, q resource.Queryer, c catalog, o resource.Object, user string) (resource.Object, error) {
	if o.String("id") == knowledgeBaseConnectorID {
		return r.knowledgeBaseConnectorDTO(o), nil
	}
	id := o.String("id")
	dto, ok := c.connectorDTOs[id]
	if !ok {
		var err error
		dto, err = r.mcp.Catalog(ctx, q, o, user)
		if err != nil {
			return nil, err
		}
		if c.connectorDTOs != nil {
			c.connectorDTOs[id] = dto
		}
	}
	return cloneConnector(dto), nil
}

func knowledgeBaseConnectorTools() []resource.Object {
	tools := []resource.Object{}
	for _, tool := range kb.MCPTools() {
		tools = append(tools, resource.Object{
			"id":               tool["name"],
			"name":             tool["name"],
			"description":      tool["description"],
			"input_schema":     tool["inputSchema"],
			"enabled":          true,
			"credits_per_call": int64(0),
		})
	}
	return tools
}

func cloneConnector(dto resource.Object) resource.Object {
	out := maps.Clone(dto)
	if credentials, ok := dto["credentials"].([]resource.Object); ok {
		cloned := make([]resource.Object, len(credentials))
		for i, credential := range credentials {
			cloned[i] = maps.Clone(credential)
		}
		out["credentials"] = cloned
	}
	return out
}

func knowledgeBaseConnector(user string) resource.Object {
	return resource.Object{
		"id":                 knowledgeBaseConnectorID,
		"name":               "知识库",
		"description":        "检索当前用户可访问的知识库文档",
		"name_i18n":          map[string]any{"zh-CN": "知识库", "en-US": "Knowledge Base"},
		"description_i18n":   map[string]any{"zh-CN": "检索当前用户可访问的知识库文档", "en-US": "Search documents in knowledge bases available to the current user"},
		"authorization_mode": "none",
		"enabled":            true,
		"ownership_type":     "user",
		"owner_user_id":      user,
		"revision":           int64(1),
		"config_revision":    int64(1),
	}
}

func (r *Resources) knowledgeBaseConnectorDTO(o resource.Object) resource.Object {
	tools := knowledgeBaseConnectorTools()
	return resource.Object{
		"id":                   o["id"],
		"name":                 o["name"],
		"description":          o["description"],
		"name_i18n":            o["name_i18n"],
		"description_i18n":     o["description_i18n"],
		"authorization_mode":   "none",
		"authorization_method": nil,
		"auth_header_name":     "",
		"icon_path":            "",
		"capabilities":         []string{"catalog", "invoke"},
		"authorization_status": "not_required",
		"connection_status":    "connected",
		"tools":                tools,
		"tools_version":        resource.Hash(tools),
		"mcp_gateway": resource.Object{
			"url":            r.publicURL + "/mcp/kb",
			"transport":      "streamable_http",
			"authentication": "api_key",
			"required_scope": "mcp:invoke",
		},
	}
}

func connectorReady(dto resource.Object) bool {
	if dto.String("authorization_mode") != "independent" {
		return dto.String("authorization_status") != "authorization_required"
	}
	for _, credential := range dto["credentials"].([]resource.Object) {
		if credential.String("authorization_status") == "authorized" {
			return true
		}
	}
	return false
}

func searchable(o resource.Object) (string, string) {
	name, description := o.String("name"), o.String("description")
	if translated, ok := o["name_i18n"].(map[string]any); ok {
		for _, key := range slices.Sorted(maps.Keys(translated)) {
			if text, ok := translated[key].(string); ok {
				name += " " + text
			}
		}
	}
	if translated, ok := o["description_i18n"].(map[string]any); ok {
		for _, key := range slices.Sorted(maps.Keys(translated)) {
			if text, ok := translated[key].(string); ok {
				description += " " + text
			}
		}
	}
	return name, description
}

func (r *Resources) list(ctx context.Context, q resource.Queryer, user, kind string, filter resource.CatalogFilter, ids []string) ([]resource.Object, error) {
	c, err := r.loadSelected(ctx, q, user, kind, ids)
	if err != nil {
		return nil, err
	}
	var items map[string]resource.Object
	var resourceType string
	switch kind {
	case "skills":
		items, resourceType = c.skills, "skill"
	case "connectors":
		items, resourceType = c.connectors, "connector"
	default:
		return nil, resource.NotFound
	}
	resourceIDs := make([]string, 0, len(items))
	for id := range items {
		resourceIDs = append(resourceIDs, id)
	}
	tags, err := r.tags(ctx, q, kind, resourceIDs)
	if err != nil {
		return nil, err
	}
	out := []resource.Object{}
	owned := []string{}
	owners := []string{}
	ownerIDs := map[string]string{}
	for id, o := range items {
		name, description := searchable(o)
		if !c.allowed(resourceType, o, user) || !filter.Matches(o.String("ownership_type"), o.String("owner_user_id"), user, name, description) {
			continue
		}
		var dto resource.Object
		switch kind {
		case "skills":
			dto = skillDTO(o)
			dto["tags"] = tags[id]
		case "connectors":
			if id == knowledgeBaseConnectorID {
				dto = r.knowledgeBaseConnectorDTO(o)
				dto["tools"] = []resource.Object{}
				dto["tools_version"] = resource.Hash(dto["tools"])
			} else {
				dto, err = r.mcp.ListEntry(ctx, q, o, user)
			}
		}
		if err != nil {
			return nil, err
		}
		if kind == "connectors" {
			dto["tags"] = tags[id]
		}
		dto["ownership_type"] = o["ownership_type"]
		owners = append(owners, o.String("owner_user_id"))
		ownerIDs[id] = o.String("owner_user_id")
		dto["revision"] = o["revision"]
		if o.String("ownership_type") == "user" && o.String("owner_user_id") == user {
			owned = append(owned, id)
		}
		out = append(out, dto)
	}
	people, err := resource.Users(ctx, q, owners)
	if err != nil {
		return nil, err
	}
	users, err := resource.SharedUsers(ctx, q, resourceType, owned)
	if err != nil {
		return nil, err
	}
	groups, err := resource.SharedGroups(ctx, q, resourceType, owned)
	if err != nil {
		return nil, err
	}
	for _, dto := range out {
		dto["user"] = people[ownerIDs[dto.String("id")]]
		if shared, ok := users[dto.String("id")]; ok {
			dto["shared_users"] = shared
			dto["shared_groups"] = groups[dto.String("id")]
		}
	}
	resource.Stable(out)
	return out, nil
}

func rollbackCatalog(ctx context.Context, tx pgx.Tx, operation, user string) {
	if err := tx.Rollback(ctx); err != nil && !errors.Is(err, pgx.ErrTxClosed) && !errors.Is(err, context.Canceled) && !errors.Is(err, context.DeadlineExceeded) {
		logging.Event(ctx, slog.Default(), slog.LevelError, "agentconfig.operation.error", "回滚 Agent 配置事务失败", "module", "agentconfig", "operation", "rollbackCatalog", "operation", operation, "user_id", user, "error", err)
	}
}

func (r *Resources) getList(w http.ResponseWriter, req *http.Request, kind string) {
	page, size, err := resource.PageParams(req)
	if err != nil {
		resource.Fail(req.Context(), w, err)
		return
	}
	filter, err := resource.ParseCatalogFilter(req)
	if err != nil {
		resource.Fail(req.Context(), w, err)
		return
	}
	u, _ := identity.UserFromContext(req.Context())
	tx, err := r.transaction(req.Context())
	if err != nil {
		resource.Fail(req.Context(), w, err)
		return
	}
	defer func() { rollbackCatalog(req.Context(), tx, "catalog_read", u.ID) }()
	selected, err := r.page(req.Context(), tx, u.ID, kind, filter, req.URL.Query().Get("sort") == "updated_at", resource.QueryTagIDs(req), page, size)
	items := []resource.Object{}
	if err == nil {
		if selected.ResourceIds == nil {
			selected.ResourceIds = []string{}
		}
		items, err = r.list(req.Context(), tx, u.ID, kind, filter, selected.ResourceIds)
	}
	if err == nil {
		order := make(map[string]int, len(selected.ResourceIds))
		for index, id := range selected.ResourceIds {
			order[id] = index
		}
		slices.SortFunc(items, func(a, b resource.Object) int {
			return order[a.String("id")] - order[b.String("id")]
		})
		err = httpapi.CachedJSON(w, req, map[string]any{kind: items, "total_count": selected.TotalCount, "page": page, "page_size": size})
	}
	if err != nil {
		resource.Fail(req.Context(), w, err)
	}
}

func (r *Resources) getTags(w http.ResponseWriter, req *http.Request, kind string) {
	filter, err := resource.ParseCatalogFilter(req)
	if err != nil {
		resource.Fail(req.Context(), w, err)
		return
	}
	u, _ := identity.UserFromContext(req.Context())
	tx, err := r.transaction(req.Context())
	if err != nil {
		resource.Fail(req.Context(), w, err)
		return
	}
	defer func() { rollbackCatalog(req.Context(), tx, "catalog_read", u.ID) }()
	selected, err := r.page(req.Context(), tx, u.ID, kind, filter, false, nil, 1, 2147483647)
	var tags map[string][]resource.Object
	if err == nil {
		tags, err = r.tags(req.Context(), tx, kind, selected.ResourceIds)
	}
	if err == nil {
		all := []resource.Object{}
		for _, resourceTags := range tags {
			all = append(all, resourceTags...)
		}
		err = httpapi.CachedJSON(w, req, map[string]any{"tags": resource.CollectTags([]resource.Object{{"tags": all}})})
	}
	if err != nil {
		resource.Fail(req.Context(), w, err)
	}
}

func (r *Resources) transaction(ctx context.Context) (pgx.Tx, error) {
	return r.store.Pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
}
func (r *Resources) RegisterAgent(router chi.Router) {
	router.Get("/skills", func(w http.ResponseWriter, req *http.Request) { r.getList(w, req, "skills") })
	router.Get("/skills/tags", func(w http.ResponseWriter, req *http.Request) { r.getTags(w, req, "skills") })
	router.Post("/resources/resolve", r.resolve)
	router.Post("/skills/catalog-entries", r.skillEntries)
	router.Get("/skills/{id}/content", func(w http.ResponseWriter, req *http.Request) {
		r.serveSkill(w, req, r.skills.ServeManifest)
	})
	router.Get("/skills/{id}/preview", func(w http.ResponseWriter, req *http.Request) {
		r.serveSkill(w, req, r.skills.ServePreview)
	})
	router.Get("/skills/{id}/package", func(w http.ResponseWriter, req *http.Request) { r.serveSkill(w, req, r.skills.ServePackage) })
}

func (r *Resources) skillEntries(w http.ResponseWriter, req *http.Request) {
	var input struct {
		IDs []string `json:"ids"`
	}
	if err := resource.Decode(w, req, &input); err != nil {
		resource.Fail(req.Context(), w, err)
		return
	}
	if len(input.IDs) > 100 {
		resource.Fail(req.Context(), w, resource.Invalid("技能 ID 数量超出限制"))
		return
	}
	items := []resource.Object{}
	if len(input.IDs) > 0 {
		u, _ := identity.UserFromContext(req.Context())
		tx, err := r.transaction(req.Context())
		if err == nil {
			defer func() { rollbackCatalog(req.Context(), tx, "catalog_read", u.ID) }()
			items, err = r.list(req.Context(), tx, u.ID, "skills", resource.CatalogFilter{Owner: "all"}, input.IDs)
		}
		if err != nil {
			resource.Fail(req.Context(), w, err)
			return
		}
	}
	w.Header().Set("Cache-Control", "private, no-store")
	resource.JSON(req.Context(), w, http.StatusOK, resource.Object{"skills": items})
}
func (r *Resources) serveSkill(w http.ResponseWriter, req *http.Request, serve func(http.ResponseWriter, *http.Request, resource.Object)) {
	u, _ := identity.UserFromContext(req.Context())
	tx, err := r.transaction(req.Context())
	if err != nil {
		resource.Fail(req.Context(), w, err)
		return
	}
	defer func() { rollbackCatalog(context.WithoutCancel(req.Context()), tx, "download", u.ID) }()
	c, err := r.load(req.Context(), tx, u.ID, "")
	if err != nil {
		resource.Fail(req.Context(), w, err)
		return
	}
	id := chi.URLParam(req, "id")
	if !c.allowed("skill", c.skills[id], u.ID) {
		resource.Fail(req.Context(), w, resource.NotFound)
		return
	}
	if err := tx.Commit(req.Context()); err != nil {
		resource.Fail(req.Context(), w, err)
		return
	}
	serve(w, req, c.skills[id])
}
func (r *Resources) resolve(w http.ResponseWriter, req *http.Request) {
	var in resource.Object
	if err := resource.Decode(w, req, &in); err != nil {
		resource.Fail(req.Context(), w, err)
		return
	}
	u, _ := identity.UserFromContext(req.Context())
	out, err := r.Resolve(req.Context(), u.ID, in)
	if err != nil {
		resource.Fail(req.Context(), w, err)
		return
	}
	resource.JSON(req.Context(), w, 200, out)
}
func uniqueIDs(items []resource.Object) []resource.Object {
	result := make([]resource.Object, 0, len(items))
	seen := map[string]bool{}
	for _, item := range items {
		id := item.String("id")
		if seen[id] {
			continue
		}
		seen[id] = true
		result = append(result, item)
	}
	return result
}

func (r *Resources) Resolve(ctx context.Context, user string, in resource.Object) (resource.Object, error) {
	tx, err := r.transaction(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { rollbackCatalog(ctx, tx, "resolve", user) }()
	c, err := r.load(ctx, tx, user, "")
	if err != nil {
		return nil, err
	}
	out := resource.Object{"issues": []resource.Object{}, "available": true}
	skills := []resource.Object{}
	selected := []resource.Object{}
	for _, id := range resource.Strings(in["skill_ids"]) {
		o := c.skills[id]
		if !c.allowed("skill", o, user) {
			return nil, resource.NotFound
		}
		selected = append(selected, o)
	}
	slices.SortFunc(selected, func(a, b resource.Object) int {
		if a.String("ownership_type") != b.String("ownership_type") {
			return strings.Compare(b.String("ownership_type"), a.String("ownership_type"))
		}
		return strings.Compare(a.String("id"), b.String("id"))
	})
	for _, o := range selected {
		skills = append(skills, skillDTO(o))
	}
	out["skills"] = uniqueIDs(skills)
	selectedConnectors := []resource.Object{}
	seenConnectors := map[string]bool{}
	for _, conn := range selectedConnectors {
		seenConnectors[conn.String("id")] = true
	}
	for _, id := range resource.Strings(in["connector_ids"]) {
		o := c.connectors[id]
		if !c.allowed("connector", o, user) {
			return nil, resource.NotFound
		}
		if seenConnectors[id] {
			continue
		}
		dto, err := r.connectorDTO(ctx, tx, c, o, user)
		if err != nil {
			return nil, err
		}
		dto["required"] = true
		selectedConnectors = append(selectedConnectors, dto)
		seenConnectors[id] = true
	}
	bindings := map[string]string{}
	if raw, exists := in["connector_bindings"]; exists {
		values, ok := raw.(map[string]any)
		if !ok {
			return nil, resource.InvalidCode("credential_binding_invalid", "凭证绑定必须为连接 ID 到凭证 ID 的对象")
		}
		for id, value := range values {
			credential, ok := value.(string)
			if !ok || credential == "" || !seenConnectors[id] {
				return nil, resource.InvalidCode("credential_binding_invalid", "凭证绑定无效，必须先选择连接")
			}
			bindings[id] = credential
		}
	}
	resolved := []resource.Object{}
	issue := func(code string, conn resource.Object) {
		for _, existing := range out["issues"].([]resource.Object) {
			if existing.String("connector_id") == conn.String("id") && existing.String("code") == code {
				if conn.Bool("required") {
					existing["blocking"] = true
					out["available"] = false
				}
				return
			}
		}
		out["issues"] = append(out["issues"].([]resource.Object), resource.Object{"code": code, "connector_id": conn["id"], "blocking": conn.Bool("required")})
		if conn.Bool("required") {
			out["available"] = false
		}
	}
	for _, conn := range selectedConnectors {
		id := conn.String("id")
		selected := bindings[id]
		if conn.String("authorization_mode") != "independent" {
			if selected != "" {
				return nil, resource.InvalidCode("credential_binding_unsupported", "此连接不使用独立凭证绑定")
			}
			if !connectorReady(conn) {
				issue("authorization_required", conn)
				continue
			}
			resolved = append(resolved, conn)
			continue
		}
		credentials := conn["credentials"].([]resource.Object)
		var chosen resource.Object
		ready := []resource.Object{}
		for _, credential := range credentials {
			if credential.String("id") == selected {
				chosen = credential
			}
			if credential.String("authorization_status") == "authorized" {
				ready = append(ready, credential)
			}
		}
		if selected != "" {
			if chosen == nil {
				return nil, resource.NotFound
			}
			if chosen.String("authorization_status") != "authorized" {
				return nil, &resource.Error{Status: 403, Code: "authorization_required", Message: "所选凭证需要认证"}
			}
		} else if len(ready) == 1 {
			chosen = ready[0]
		} else {
			code := "credential_selection_required"
			if len(ready) == 0 {
				code = "authorization_required"
			}
			issue(code, conn)
			continue
		}
		conn["credential_id"] = chosen["id"]
		for _, key := range []string{"authorization_status", "connection_status", "tools", "tools_version", "mcp_gateway"} {
			conn[key] = chosen[key]
		}
		delete(conn, "credentials")
		resolved = append(resolved, conn)
	}

	resource.Stable(resolved)
	out["connectors"] = resolved
	delete(out, "version")
	out["version"] = resource.Hash(out)
	return out, nil
}
