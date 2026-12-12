import { env } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { query } from "../src/db.js";
import { questionEnum, QUESTION_SQL, type Question } from "../src/sales.js";


describe("step-05 sales database", () => {
  it("challenges an unauthenticated /mcp request", async () => {
    const response = await exports.default.fetch("http://localhost/mcp", {
      method: "POST",
      headers: { Host: "localhost", "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toMatch(/Bearer/i);
  });

  it("has the five normalized tables with keys in information_schema", async () => {
    const rows = await query<{ table_name: string }>(
      env,
      `SELECT table_name FROM information_schema.columns
       WHERE table_schema='public' AND table_name = ANY($1::text[]) GROUP BY table_name ORDER BY table_name`,
      [["customers", "categories", "products", "orders", "order_items"]]
    );
    expect(rows.map((row) => row.table_name)).toEqual([
      "categories",
      "customers",
      "order_items",
      "orders",
      "products",
    ]);
  });

  it("answers all ten named questions from the demo company", async () => {
    for (const question of questionEnum.options) {
      const rows = await query<Record<string, unknown>>(env, QUESTION_SQL[question], ["demo-org"]);
      expect(Array.isArray(rows), question).toBe(true);
    }
    const revenue = await query<{ month: string; revenue: string }>(
      env,
      QUESTION_SQL.monthly_revenue,
      ["demo-org"]
    );
    expect(revenue.length).toBeGreaterThan(0);
    expect(Number(revenue[0]!.revenue)).toBeGreaterThan(0);
  });

  it("never returns another company's rows", async () => {
    const stranger = `org-${crypto.randomUUID()}`;
    for (const question of ["monthly_revenue", "top_products", "best_customers"] as Question[]) {
      const rows = await query<Record<string, unknown>>(env, QUESTION_SQL[question], [stranger]);
      expect(rows, question).toHaveLength(0);
    }
  });

  it("shows the anomalies the flat spreadsheet causes", async () => {
    const anomalies = await query<{ anomaly: string; subject: string }>(
      env,
      `SELECT 'customer_with_two_cities' AS anomaly, customer_name AS subject
       FROM staging.flat_sales WHERE org_id=$1 GROUP BY customer_name HAVING COUNT(DISTINCT customer_city) > 1
       UNION ALL
       SELECT 'product_with_two_prices' AS anomaly, split_part(product_cell,';',1) AS subject
       FROM staging.flat_sales WHERE org_id=$1 GROUP BY split_part(product_cell,';',1) HAVING COUNT(DISTINCT unit_price) > 1`,
      ["demo-org"]
    );
    expect(anomalies.map((row) => row.anomaly)).toContain("customer_with_two_cities");
    expect(anomalies.map((row) => row.anomaly)).toContain("product_with_two_prices");
  });

  it("keeps the price at the time of sale on order_items", async () => {
    const rows = await query<{ unit_price: string; list_price: string }>(
      env,
      `SELECT oi.unit_price::text, p.list_price::text FROM order_items oi
       JOIN products p ON p.org_id=oi.org_id AND p.product_id=oi.product_id
       WHERE oi.org_id=$1 AND oi.unit_price <> p.list_price LIMIT 5`,
      ["demo-org"]
    );
    expect(rows.length).toBeGreaterThan(0);
  });
});
