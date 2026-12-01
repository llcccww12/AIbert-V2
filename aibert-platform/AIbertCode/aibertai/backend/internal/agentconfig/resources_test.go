package agentconfig

import (
	"context"
	"testing"

	"aibertai.local/backend/internal/mcp"
	"aibertai.local/backend/internal/resource"
)

func TestUniqueIDsPreservesSameNameResources(t *testing.T) {
	items := []resource.Object{
		{"id": "admin-id", "name": "同名", "origin": "local"},
		{"id": "package-id", "name": "同名", "origin": "package"},
		{"id": "admin-id", "name": "同名", "origin": "local"},
	}
	result := uniqueIDs(items)
	if len(result) != 2 || result[0].String("id") != "admin-id" || result[1].String("id") != "package-id" {
		t.Fatalf("应保留不同 ID 的同名资源: %v", result)
	}
}

func TestKnowledgeBaseConnectorCatalog(t *testing.T) {
	r := &Resources{mcp: &mcp.Service{PublicURL: "https://example.com"}}
	connector := knowledgeBaseConnector("user-1")
	c := catalog{connectors: map[string]resource.Object{connector.String("id"): connector}, grants: map[string]bool{}}
	if !c.allowed("connector", connector, "user-1") {
		t.Fatal("built-in knowledge base connector must be available to its owner")
	}
	if c.allowed("connector", connector, "user-2") {
		t.Fatal("built-in knowledge base connector must not leak to other users")
	}

	dto, err := r.connectorDTO(context.Background(), nil, c, connector, "user-1")
	if err != nil {
		t.Fatalf("catalog built-in knowledge base connector: %v", err)
	}
	if dto.String("authorization_status") != "not_required" || dto.String("connection_status") != "connected" {
		t.Fatalf("unexpected authorization state: %v", dto)
	}
	capabilities, _ := dto["capabilities"].([]string)
	if len(capabilities) != 2 || capabilities[0] != "catalog" || capabilities[1] != "invoke" {
		t.Fatalf("unexpected capabilities: %v", dto["capabilities"])
	}
	gateway, _ := dto["mcp_gateway"].(resource.Object)
	if gateway.String("url") != "https://example.com/mcp/kb" || gateway.String("transport") != "streamable_http" || gateway.String("authentication") != "api_key" || gateway.String("required_scope") != "mcp:invoke" {
		t.Fatalf("unexpected gateway: %v", gateway)
	}
	tools := dto["tools"].([]resource.Object)
	if len(tools) == 0 || dto.String("tools_version") != resource.Hash(tools) {
		t.Fatalf("知识库连接器应返回工具及版本: %v", dto)
	}
	for _, tool := range tools {
		if tool.String("id") != tool.String("name") {
			t.Fatalf("知识库工具标识不兼容: %v", tool)
		}
	}
}
