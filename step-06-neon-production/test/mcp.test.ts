import { env } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { forTenant, query } from "../src/db.js";
import { ensureSeeded } from "../src/seed.js";

const TABLES = ["customers", "categories", "products", "orders", "order_items", "staging.flat_sales"];
const DEMO = "demo-org";

describe("step-06 production data access", () => {
  it("challenges an unauthenticated /mcp request", async () => {
    const response = await exports.default.fetch("http://localhost/mcp", {
      method: "POST",
      headers: { Host: "localhost", "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toMatch(/Bearer/i);
  });

  it("uses a connector role with no BYPASSRLS", async () => {
    const rows = await query<{ rolbypassrls: boolean }>(
      env,
      "SELECT rolbypassrls FROM pg_roles WHERE rolname = 'stockroom_connector'"
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.rolbypassrls).toBe(false);
  });

  it("sets the company per transaction and fails closed without one", async () => {
    const inside = await forTenant(env, DEMO, async (client) => {
      const result = await client.query<{ setting: string | null }>(
        "SELECT current_setting('app.tenant_id', true) AS setting"
      );
      return result.rows[0]!.setting;
    });
    expect(inside).toBe(DEMO);

    const outside = await query<{ setting: string | null }>(
      env,
      "SELECT current_setting('app.tenant_id', true) AS setting"
    );
    expect(outside[0]!.setting).toBeNull();
  });

  it("data matrix: a company sees only its own rows in every table", async () => {
    const stranger = `org-${crypto.randomUUID()}`;
    for (const table of TABLES) {
      const mine = await query<{ n: number }>(env, `SELECT COUNT(*)::int AS n FROM ${table}`, [], DEMO);
      const theirs = await query<{ n: number }>(env, `SELECT COUNT(*)::int AS n FROM ${table}`, [], stranger);
      expect(mine[0]!.n, table).toBeGreaterThan(0);
      expect(theirs[0]!.n, table).toBe(0);
    }
  });

  it("auto-seeds a new company through RLS without touching demo data", async () => {
    const fresh = `org-${crypto.randomUUID()}`;
    await ensureSeeded(env, fresh);
    const seeded = await query<{ n: number }>(env, "SELECT COUNT(*)::int AS n FROM orders", [], fresh);
    expect(seeded[0]!.n).toBeGreaterThan(0);
    const demo = await query<{ n: number }>(env, "SELECT COUNT(*)::int AS n FROM orders", [], DEMO);
    expect(demo[0]!.n).toBe(20);
  });

  it("rolls back the whole order when a line fails", async () => {
    const before = await query<{ n: number }>(env, "SELECT COUNT(*)::int AS n FROM orders", [], DEMO);
    const customer = await query<{ customer_id: string }>(
      env,
      "SELECT customer_id FROM customers WHERE org_id=$1 LIMIT 1",
      [DEMO],
      DEMO
    );
    await expect(
      forTenant(env, DEMO, async (client) => {
        await client.query(
          "INSERT INTO orders (org_id, order_id, customer_id, order_date) VALUES ($1,$2,$3,CURRENT_DATE)",
          [DEMO, `ORD-TEST-${crypto.randomUUID()}`, customer[0]!.customer_id]
        );
        throw new Error("simulated bad line");
      })
    ).rejects.toThrow("simulated bad line");
    const after = await query<{ n: number }>(env, "SELECT COUNT(*)::int AS n FROM orders", [], DEMO);
    expect(after[0]!.n).toBe(before[0]!.n);
  });
});
