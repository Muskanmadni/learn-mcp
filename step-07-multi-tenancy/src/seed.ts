import { forTenant, query } from "./db.js";
import type { TenantContext } from "./tenant.js";

/**
 * A newly signed-in company starts with a copy of the demo sales data.
 *
 * With FORCE RLS, the connector cannot read demo-org rows while its tenant is
 * set to the new company. So read the demo rows in their own transaction, then
 * write the copies in the new company's transaction. Never overwrite real data.
 */
const COLUMNS: Record<string, string> = {
  customers: "customer_id, name, email, city",
  categories: "category_id, name",
  products: "product_id, name, category_id, list_price",
  orders: "order_id, customer_id, order_date",
  order_items: "order_id, line_no, product_id, quantity, unit_price",
};
const FLAT_COLUMNS =
  "order_id, order_date, customer_name, customer_email, customer_city, product_cell, category, unit_price, quantity";

export async function ensureSeeded(env: Env, ctx: TenantContext): Promise<void> {
  const orgId = ctx.orgId;
  if (orgId === "demo-org") return;

  const existing = await query<{ one: number }>(
    env,
    "SELECT 1 AS one FROM orders WHERE org_id = $1 LIMIT 1",
    [orgId],
    orgId
  );
  if (existing.length > 0) return;

  // Read the demo company's rows while the tenant is demo-org.
  const demo = await forTenant(env, "demo-org", async (client) => {
    const data: Record<string, Record<string, unknown>[]> = {};
    for (const [table, fields] of Object.entries(COLUMNS)) {
      const result = await client.query(`SELECT ${fields} FROM ${table} WHERE org_id = $1`, ["demo-org"]);
      data[table] = result.rows;
    }
    const flat = await client.query(`SELECT ${FLAT_COLUMNS} FROM staging.flat_sales WHERE org_id = $1`, [
      "demo-org",
    ]);
    data.flat = flat.rows;
    return data;
  });

  // Write them as the new company, still under forced RLS.
  await forTenant(env, ctx, async (client) => {
    for (const [table, fields] of Object.entries(COLUMNS)) {
      const names = fields.split(", ");
      const placeholders = names.map((_, index) => `$${index + 2}`).join(", ");
      for (const row of demo[table] ?? []) {
        await client.query(
          `INSERT INTO ${table} (org_id, ${fields}) VALUES ($1, ${placeholders})`,
          [orgId, ...names.map((name) => row[name])]
        );
      }
    }
    const flatNames = FLAT_COLUMNS.split(", ");
    const flatPlaceholders = flatNames.map((_, index) => `$${index + 2}`).join(", ");
    for (const row of demo.flat ?? []) {
      await client.query(
        `INSERT INTO staging.flat_sales (org_id, ${FLAT_COLUMNS}) VALUES ($1, ${flatPlaceholders})`,
        [orgId, ...flatNames.map((name) => row[name])]
      );
    }
  });
}
