import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { query } from "../../src/db.js";
import { resolveTenant } from "../../src/identity.js";
import {
  tenantEnvelope,
  tenantKey,
  tenantObjectName,
  type TenantContext,
} from "../../src/tenant.js";

function ctx(orgId: string, overrides: Partial<TenantContext> = {}): TenantContext {
  return {
    orgId,
    userId: `user-${orgId}`,
    role: "member",
    tier: "shared",
    databaseBinding: "HYPERDRIVE",
    requestId: crypto.randomUUID(),
    ...overrides,
  };
}

import { authSchemaSql } from "../auth-schema.js";

beforeAll(async () => {
  for (const statement of authSchemaSql.split(";").map((s) => s.trim()).filter(Boolean)) {
    await env.AUTH_DB.prepare(statement).run();
  }
});

describe("tenancy helpers", () => {
  it("builds company-scoped keys, object names and envelopes", () => {
    const c = ctx("org-A", { userId: "u1", requestId: "r1" });
    expect(tenantKey(c, "settings")).toBe("org:org-A:settings");
    expect(tenantObjectName(c, "draft")).toBe("org:org-A:object:draft");
    expect(tenantEnvelope(c)).toEqual({ orgId: "org-A", userId: "u1", requestId: "r1" });
    expect(tenantKey(c, "settings")).not.toBe(tenantKey(ctx("org-B"), "settings"));
  });
});

describe("cross-tenant isolation", () => {
  it("routes a shared and a dedicated company to their own databases", async () => {
    const shared = ctx("demo-org");
    const dedicated = ctx("ent-org", {
      tier: "enterprise",
      databaseBinding: "HYPERDRIVE_ENTERPRISE",
    });
    const stranger = ctx("org-not-registered");

    for (const tenant of [shared, dedicated]) {
      const rows = await query<{ n: number }>(env, "SELECT COUNT(*)::int AS n FROM orders", [], tenant);
      expect(rows[0]!.n, tenant.orgId).toBeGreaterThan(0);
    }
    const none = await query<{ n: number }>(env, "SELECT COUNT(*)::int AS n FROM orders", [], stranger);
    expect(none[0]!.n).toBe(0);
  });

  it("hides a guessed order id from another company", async () => {
    const dedicated = ctx("ent-org", { tier: "enterprise", databaseBinding: "HYPERDRIVE_ENTERPRISE" });
    const guessed = `ORD-SECRET-${crypto.randomUUID().slice(0, 8)}`;
    await query(
      env,
      `INSERT INTO orders (org_id, order_id, customer_id, order_date)
       SELECT $1, $2, customer_id, CURRENT_DATE FROM customers WHERE org_id=$1 LIMIT 1`,
      ["ent-org", guessed],
      dedicated
    );
    const found = await query<{ n: number }>(
      env,
      "SELECT COUNT(*)::int AS n FROM orders WHERE order_id = $1",
      [guessed],
      ctx("demo-org")
    );
    expect(found[0]!.n).toBe(0);
  });

  it("a query with its WHERE clause removed still cannot cross companies", async () => {
    const rows = await query<{ n: number }>(env, "SELECT COUNT(*)::int AS n FROM orders", [], ctx("org-not-registered"));
    expect(rows[0]!.n).toBe(0);
  });

  it("caches settings under company-scoped KV keys", async () => {
    const a = ctx("org-A");
    const b = ctx("org-B");
    await env.SETTINGS.put(tenantKey(a, "settings"), JSON.stringify({ currency: "PKR" }));
    expect(await env.SETTINGS.get(tenantKey(b, "settings"))).toBeNull();
    expect(await env.SETTINGS.get(tenantKey(a, "settings"))).toContain("PKR");
  });

  it("refuses a removed member and follows a demotion on the next call", async () => {
    const userId = crypto.randomUUID();
    const now = new Date().toISOString();
    await env.AUTH_DB.batch([
      env.AUTH_DB.prepare(
        "INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)"
      ).bind(userId, "Tester", `tester-${userId}@example.test`, now, now),
      env.AUTH_DB.prepare(
        "INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'admin', ?)"
      ).bind(crypto.randomUUID(), "demo-org", userId, now),
    ]);

    const resolved = await resolveTenant({} as never, env, userId);
    expect(resolved.role).toBe("admin");
    expect(resolved.orgId).toBe("demo-org");

    await env.AUTH_DB.prepare("UPDATE member SET role='member' WHERE userId=?").bind(userId).run();
    const demoted = await resolveTenant({} as never, env, userId);
    expect(demoted.role).toBe("member");

    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId=?").bind(userId).run();
    await expect(resolveTenant({} as never, env, userId)).rejects.toThrow(/No company membership/);
  });
});
