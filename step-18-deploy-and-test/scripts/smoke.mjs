// Post-deploy smoke test on production or staging /mcp.
// Requires SMOKE_URL (the /mcp URL) and SMOKE_TOKEN (a valid access token).
import assert from "node:assert/strict";

const url = process.env.SMOKE_URL;
const token = process.env.SMOKE_TOKEN;
if (!url || !token) {
  console.log("Smoke test skipped: set SMOKE_URL (https://<worker>/mcp) and SMOKE_TOKEN (a signed-in access token).");
  process.exit(0);
}

async function rpc(id, method, params) {
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": method,
      ...(params.name ? { "Mcp-Name": String(params.name) } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
  assert.equal(res.status, 200, `${method} returned ${res.status}`);
  return res.json();
}

const list = await rpc(1, "tools/list", {});
const tools = list.result?.tools ?? [];
assert.ok(tools.length >= 25, `expected >= 25 tools, got ${tools.length}`);
const read = await rpc(2, "tools/call", { name: "get_company_settings", arguments: {} });
assert.ok(!read.error, `read call failed: ${read.error?.message ?? "unknown"}`);
console.log(`Smoke passed on ${url}: ${tools.length} tools, get_company_settings ok.`);
