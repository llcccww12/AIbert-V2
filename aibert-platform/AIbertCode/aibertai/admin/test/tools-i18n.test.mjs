import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import test from "node:test"

test("enterprise resource navigation has no managed MCP connector entry", async () => {
  const sources = await Promise.all(
    ["App.tsx", "lib/routes.ts", "components/app-sidebar.tsx", "components/enterprise-resource-nav.tsx"]
      .map((path) => readFile(new URL("../src/" + path, import.meta.url), "utf8"))
  )
  for (const source of sources) {
    assert.doesNotMatch(source, /ToolsPage|mcpConnectors|resources\/(?:tools|mcp-connectors)/)
  }
  for (const path of ["pages/tools-page.tsx", "components/connector-credentials.tsx"]) {
    await assert.rejects(readFile(new URL("../src/" + path, import.meta.url)), { code: "ENOENT" })
  }
})
