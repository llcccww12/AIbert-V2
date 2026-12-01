package agentconfig

import (
	"context"
	"encoding/json"
	"strings"

	"aibertai.local/backend/internal/agentconfig/sqlc"
	"aibertai.local/backend/internal/resource"
)

func (r *Resources) tags(ctx context.Context, q resource.Queryer, kind string, ids []string) (map[string][]resource.Object, error) {
	out := make(map[string][]resource.Object, len(ids))
	if len(ids) == 0 {
		return out, nil
	}
	for _, id := range ids {
		out[id] = []resource.Object{}
	}
	rows, err := sqlc.New(q).CatalogTags(ctx, sqlc.CatalogTagsParams{ResourceType: strings.TrimSuffix(kind, "s"), ResourceIds: ids})
	if err != nil {
		return nil, err
	}
	for _, row := range rows {
		out[row.ResourceID] = append(out[row.ResourceID], resource.Object{"id": row.ID, "name": row.Name})
	}
	return out, nil
}

type catalogPage struct {
	ResourceIds []string
	TotalCount  int64
}

func (r *Resources) page(ctx context.Context, q resource.Queryer, user, kind string, filter resource.CatalogFilter, newest bool, tags []string, page, size int) (catalogPage, error) {
	system, err := resource.CanUseSystem(ctx, q, user)
	if err != nil {
		return catalogPage{}, err
	}
	queries := sqlc.New(q)
	grants, err := r.grants(ctx, q, user)
	if err != nil {
		return catalogPage{}, err
	}
	resourceType := strings.TrimSuffix(kind, "s")
	ids := []string{}
	for _, grant := range grants {
		if grant.String("kind") == resourceType {
			ids = append(ids, grant.String("id"))
		}
	}
	args := sqlc.CatalogSkillsPageParams{
		ResourceType: resourceType, SystemAccess: system, UserID: user, GrantedIds: ids,
		OwnerFilter: filter.Owner, NewestFirst: newest, SearchQuery: strings.ToLower(filter.Query), TagIds: tags,
		PageOffset: int32((page - 1) * size), PageSize: int32(size),
	}
	switch kind {
	case "skills":
		row, err := queries.CatalogSkillsPage(ctx, args)
		return catalogPage(row), err
	case "connectors":
		builtin, err := json.Marshal(knowledgeBaseConnector(user))
		if err != nil {
			return catalogPage{}, err
		}
		row, err := queries.CatalogConnectorsPage(ctx, sqlc.CatalogConnectorsPageParams{
			ResourceType: args.ResourceType, SystemAccess: args.SystemAccess,
			UserID: args.UserID, GrantedIds: args.GrantedIds, OwnerFilter: args.OwnerFilter,
			SearchQuery: args.SearchQuery, TagIds: args.TagIds,
			PageOffset: args.PageOffset, PageSize: args.PageSize, BuiltinConnector: builtin,
		})
		return catalogPage(row), err
	default:
		return catalogPage{}, resource.NotFound
	}
}
