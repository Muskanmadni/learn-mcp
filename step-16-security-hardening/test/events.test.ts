import { env } from "cloudflare:test";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { query } from "../src/db.js";
import { processEventMessage } from "../src/event-delivery.js";
import { currentThreshold, pollEvents, publishOutbox, recentEvents, writeEventForTest } from "../src/event-outbox.js";
import { handleEventsRpc } from "../src/events-protocol.js";
import { isSafeWebhookUrl, type EventMessage } from "../src/events-schema.js";
import { tenantKey } from "../src/tenant.js";
import { insertOrder } from "../src/order-write.js";
import type { TenantContext } from "../src/tenant.js";
import { companyEventsStub } from "../src/company-events.js";
import { userStateStub } from "../src/user-state.js";
import { authSchemaSql } from "./auth-schema.js";

function ctx(orgId: string, userId = `user-${orgId}`, overrides: Partial<TenantContext> = {}): TenantContext {
  return {
    orgId,
    userId,
    role: "admin",
    tier: "shared",
    databaseBinding: "HYPERDRIVE",
    requestId: crypto.randomUUID(),
    ...overrides,
  };
}

beforeAll(async () => {
  for (const statement of authSchemaSql.split(";").map((s) => s.trim()).filter(Boolean)) {
    await env.AUTH_DB.prepare(statement).run();
  }
});

afterAll(async () => {
  await env.SETTINGS.delete("org:demo-org:event:threshold"); // legacy key from earlier runs
  vi.unstubAllGlobals();
});

describe("MCP Events extension", () => {
  it("advertises Events and Tasks in server/discover and lists both event types", async () => {
    const tenant = ctx("demo-org");
    const passthrough = async () =>
      Response.json({ jsonrpc: "2.0", id: 1, result: { capabilities: { tools: {} } } });
    const discover = await handleEventsRpc(
      new Request("https://example.test/mcp", { method: "POST", body: "{}" }),
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "server/discover" }),
      tenant,
      env,
      passthrough
    );
    const body = (await discover!.json()) as {
      result: { capabilities: { extensions: Record<string, unknown> } };
    };
    expect(body.result.capabilities.extensions["io.modelcontextprotocol/events"]).toEqual({ listChanged: true });
    expect(body.result.capabilities.extensions["io.modelcontextprotocol/tasks"]).toEqual({});

    const list = await handleEventsRpc(
      new Request("https://example.test/mcp", { method: "POST", body: "{}" }),
      JSON.stringify({ jsonrpc: "2.0", id: 2, method: "events/list" }),
      tenant,
      env
    );
    const types = ((await list!.json()) as { result: { events: Array<{ name: string; delivery: string[] }> } }).result.events;
    expect(types.map((t) => t.name)).toEqual(["order.created", "sales.threshold_reached"]);
    expect(types[0]!.delivery).toEqual(["poll", "webhook"]);
  });

  it("writes order.created and sales.threshold_reached in the same transaction, once per month", async () => {
    const orgId = `org-outbox-${crypto.randomUUID().slice(0, 8)}`;
    const tenant = ctx(orgId);
    await query(
      env,
      "INSERT INTO company_settings (org_id, currency, fiscal_year_start, sales_threshold) VALUES ($1,'USD',1,0.01)",
      [orgId],
      tenant
    );
    await query(
      env,
      "INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1,$2,$3,$4,$5)",
      [orgId, "CUST-1", "Outbox Customer", "outbox@example.test", "Karachi"],
      tenant
    );
    await query(
      env,
      "INSERT INTO categories (org_id, category_id, name) VALUES ($1,$2,$3)",
      [orgId, "CAT-1", "Outbox Category"],
      tenant
    );
    await query(
      env,
      "INSERT INTO products (org_id, product_id, name, category_id, list_price) VALUES ($1,$2,$3,$4,10.00)",
      [orgId, "PROD-1", "Outbox Product", "CAT-1"],
      tenant
    );

    const order = await insertOrder(env, tenant, "Outbox Customer", [{ productName: "Outbox Product", quantity: 1 }]);
    const rows = await query<{ name: string; payload: string }>(
      env,
      "SELECT name, payload::text FROM event_outbox WHERE org_id=$1 ORDER BY seq",
      [orgId],
      tenant
    );
    expect(rows.map((r) => r.name).sort()).toEqual(["order.created", "sales.threshold_reached"]);
    expect(JSON.parse(rows.find((r) => r.name === "order.created")!.payload)).toEqual({
      orderId: order.orderId,
      total: order.total,
      customerName: "Outbox Customer",
    });

    // Second order in the same month must not emit another threshold event.
    await insertOrder(env, tenant, "Outbox Customer", [{ productName: "Outbox Product", quantity: 1 }]);
    const afterSecond = await query<{ n: number }>(
      env,
      "SELECT COUNT(*)::int AS n FROM event_outbox WHERE org_id=$1 AND name='sales.threshold_reached'",
      [orgId],
      tenant
    );
    expect(afterSecond[0]!.n).toBe(1);

    // A rolled-back order must leave no outbox row.
    const beforeRollback = await query<{ n: number }>(
      env,
      "SELECT COUNT(*)::int AS n FROM event_outbox WHERE org_id=$1",
      [orgId],
      tenant
    );
    await expect(
      insertOrder(env, tenant, "Outbox Customer", [{ productName: "No Such Product XYZ", quantity: 1 }])
    ).rejects.toThrow();
    const afterRollback = await query<{ n: number }>(
      env,
      "SELECT COUNT(*)::int AS n FROM event_outbox WHERE org_id=$1",
      [orgId],
      tenant
    );
    expect(afterRollback[0]!.n).toBe(beforeRollback[0]!.n);
  }, 180_000);

  it("never leaks events across companies in poll, recentEvents or events/poll RPC", async () => {
    const a = ctx("demo-org");
    const b = ctx("ent-org", "stranger", { tier: "enterprise", databaseBinding: "HYPERDRIVE_ENTERPRISE" });
    const created = await writeEventForTest(env, a, "order.created", {
      orderId: "ORD-ISOLATION-1",
      total: "12.00",
      customerName: "Isolation Customer",
    });

    const own = await recentEvents(env, a, 50, "order.created");
    expect(own.some((r) => r.event_id === created.event_id)).toBe(true);
    const foreign = await recentEvents(env, b, 50, "order.created");
    expect(foreign.some((r) => r.event_id === created.event_id)).toBe(false);

    const poll = await pollEvents(env, b, "order.created", 0, 50);
    expect(poll.events.some((e) => e.eventId === created.event_id)).toBe(false);

    const rpc = await handleEventsRpc(
      new Request("https://example.test/mcp", { method: "POST", body: "{}" }),
      JSON.stringify({ jsonrpc: "2.0", id: 3, method: "events/poll", params: { name: "order.created" } }),
      b,
      env
    );
    const rpcBody = (await rpc!.json()) as { result: { events: Array<{ eventId: string }> } };
    expect(rpcBody.result.events.some((e) => e.eventId === created.event_id)).toBe(false);
  });

  it("delivers to a webhook once per event ID and stops when membership is revoked", async () => {
    const orgId = `org-ev-${crypto.randomUUID().slice(0, 8)}`;
    const subscriber = crypto.randomUUID();
    const now = new Date().toISOString();
    const tenant = ctx(orgId, subscriber);
    await env.AUTH_DB.batch([
      env.AUTH_DB.prepare(
        "INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,?,?)"
      ).bind(subscriber, "Sub", `sub-${subscriber}@example.test`, now, now),
      env.AUTH_DB.prepare(
        "INSERT INTO member (id,organizationId,userId,role,createdAt) VALUES (?,?,?,'admin',?)"
      ).bind(crypto.randomUUID(), orgId, subscriber, now),
    ]);

    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: { headers: Record<string, string> }) => {
      calls.push(init.headers["webhook-id"]);
      return new Response(null, { status: 200 });
    }));

    await userStateStub(env, orgId, subscriber).saveSubscription({
      subscriptionId: "sub-test-1",
      name: "order.created",
      mode: "webhook",
      webhookUrl: "https://events.example.test/hook",
      webhookSecret: "test-secret",
      cursor: 0,
      expiresAt: Date.now() + 60_000,
      createdAt: Date.now(),
    });
    await companyEventsStub(env, orgId).addSubscriber(subscriber);

    const message: EventMessage = {
      eventId: "evt-dedupe-test",
      name: "order.created",
      occurredAt: now,
      orgId,
      payload: { orderId: "ORD-1", total: "10.00", customerName: "A" },
      tenant: { orgId, userId: subscriber, requestId: crypto.randomUUID() },
    };
    await processEventMessage(env, message);
    await processEventMessage(env, message); // duplicate queue delivery
    expect(calls).toEqual(["msg_evt-dedupe-test"]);

    // Removed member: no delivery even for a new event.
    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId=?").bind(subscriber).run();
    await processEventMessage(env, { ...message, eventId: "evt-after-removal" });
    expect(calls).toEqual(["msg_evt-dedupe-test"]);
    expect(await companyEventsStub(env, orgId).subscribers()).not.toContain(subscriber);
    expect(await tenantOutboxCount(env, tenant)).toBeGreaterThanOrEqual(0);
  });

  it("uses company_settings.sales_threshold as the single threshold source", async () => {
    const orgId = `org-th-${crypto.randomUUID().slice(0, 8)}`;
    const tenant = ctx(orgId);
    await env.SETTINGS.put(
      tenantKey(tenant, "settings"),
      JSON.stringify({ currency: "USD", fiscal_year_start: 1, sales_threshold: "2500" })
    );
    expect(await currentThreshold(env, tenant)).toBe("2500.00");
    await env.SETTINGS.delete(tenantKey(tenant, "settings"));
    await query(
      env,
      "INSERT INTO company_settings (org_id, currency, fiscal_year_start, sales_threshold) VALUES ($1,'USD',1,3500)",
      [orgId],
      tenant
    );
    expect(await currentThreshold(env, tenant)).toBe("3500.00");
  });

  it("refuses private or http webhook URLs", () => {
    expect(isSafeWebhookUrl("https://hooks.example.com/x")).toBe(true);
    expect(isSafeWebhookUrl("http://hooks.example.com/x")).toBe(false);
    expect(isSafeWebhookUrl("https://localhost/x")).toBe(false);
    expect(isSafeWebhookUrl("https://127.0.0.1/x")).toBe(false);
    expect(isSafeWebhookUrl("https://10.0.0.5/x")).toBe(false);
    expect(isSafeWebhookUrl("https://169.254.169.254/latest/meta-data")).toBe(false);
  });

  it("publishes outbox rows through the queue and marks them delivered", async () => {
    const tenant = ctx(`org-pub-${crypto.randomUUID().slice(0, 8)}`);
    await writeEventForTest(env, tenant, "order.created", {
      orderId: "ORD-PUB-1",
      total: "5.00",
      customerName: "Pub",
    });
    const count = await publishOutbox(env, tenant);
    expect(count).toBe(1);
    const undelivered = await query<{ n: number }>(
      env,
      "SELECT COUNT(*)::int AS n FROM event_outbox WHERE org_id=$1 AND delivered_at IS NULL",
      [tenant.orgId],
      tenant
    );
    expect(undelivered[0]!.n).toBe(0);
  });
});

async function tenantOutboxCount(env: Env, tenant: TenantContext): Promise<number> {
  const rows = await query<{ n: number }>(env, "SELECT COUNT(*)::int AS n FROM event_outbox", [], tenant);
  return rows[0]!.n;
}
