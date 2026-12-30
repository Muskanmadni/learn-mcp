import { env } from "cloudflare:test";
import { createMcpHandler } from "agents/mcp/server";
import { beforeAll, describe, expect, it } from "vitest";
import { createServer } from "../src/index.js";
import type { TenantContext } from "../src/tenant.js";
import { userStateStub } from "../src/user-state.js";
import { authSchemaSql } from "./auth-schema.js";

function tenant(orgId: string, userId: string): TenantContext {
  return {
    orgId,
    userId,
    role: "admin",
    tier: "shared",
    databaseBinding: "HYPERDRIVE",
    requestId: crypto.randomUUID(),
  };
}

const handler = createMcpHandler(async (ctx) => {
  const t = (ctx.authInfo as { tenant?: TenantContext } | undefined)?.tenant;
  if (!t) throw new Error("No tenant");
  return createServer(t);
}, { legacy: "reject" });

async function rpc(t: TenantContext, method: string, params: Record<string, unknown>, scopes = "mcp:read mcp:tools") {
  const authInfo = { token: "", clientId: "integration-test", scopes: scopes.split(" "), tenant: t };
  const request = new Request("https://example.test/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": method,
      ...(params.name ? { "Mcp-Name": String(params.name) } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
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
  const resp = await handler.fetch(request, { authInfo } as never);
  return { status: resp.status, body: (await resp.json()) as Record<string, unknown> };
}

beforeAll(async () => {
  for (const statement of authSchemaSql.split(";").map((s) => s.trim()).filter(Boolean)) {
    await env.AUTH_DB.prepare(statement).run();
  }
});

describe("MCP integration over HTTP", () => {
  it("lists tools and calls a read-only tool as two different users", async () => {
    const a = tenant("demo-org", "user-a");
    const b = tenant("demo-org", "user-b");
    const list = await rpc(a, "tools/list", {});
    expect(list.status).toBe(200);
    const names = ((list.body.result as { tools: Array<{ name: string }> }).tools ?? []).map((t) => t.name);
    expect(names).toContain("list_orders");
    expect(names).toContain("list_recent_events");
    expect(names).toContain("cancel_report");

    const read = await rpc(a, "tools/call", { name: "get_company_settings", arguments: {} });
    expect(read.status).toBe(200);
    expect(JSON.stringify(read.body)).toContain("sales threshold");
    expect(JSON.stringify(read.body)).toContain("untrusted");

    const other = await rpc(b, "tools/call", { name: "view_draft", arguments: {} });
    expect(other.status).toBe(200);
  });

  it("keeps one user's Durable Object draft isolated from another user", async () => {
    const a = tenant("demo-org", "draft-user-a");
    const b = tenant("demo-org", "draft-user-b");
    await userStateStub(env, a.orgId, a.userId).addItem("Karachi Foods", "Widget A", 2);
    const draftA = await userStateStub(env, a.orgId, a.userId).getDraft();
    const draftB = await userStateStub(env, b.orgId, b.userId).getDraft();
    expect(draftA?.items[0]?.quantity).toBe(2);
    expect(draftB).toBeNull();
  });

  it("refuses a write tool when the token lacks mcp:tools scope", async () => {
    const t = tenant("demo-org", "read-only-user");
    const res = await rpc(t, "tools/call", { name: "cancel_report", arguments: { ref: "RPT-12345678" } }, "mcp:read");
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(res.body)).toMatch(/403|insufficient_scope|MissingRequiredClientCapability|scope/i);
  });
});
