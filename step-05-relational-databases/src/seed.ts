import { query } from "./db.js";

/**
 * A newly signed-in company starts with the demo sales data so its tools have
 * something to answer. Existing data is never overwritten.
 */
export async function ensureSeeded(env: Env, orgId: string): Promise<void> {
  const existing = await query<{ one: number }>(
    env,
    "SELECT 1 AS one FROM orders WHERE org_id = $1 LIMIT 1",
    [orgId]
  );
  if (existing.length > 0) return;

  const columns: Record<string, string> = {
    customers: "customer_id, name, email, city",
    categories: "category_id, name",
    products: "product_id, name, category_id, list_price",
    orders: "order_id, customer_id, order_date",
    order_items: "order_id, line_no, product_id, quantity, unit_price",
  };
  for (const [table, fields] of Object.entries(columns)) {
    await query(
      env,
      `INSERT INTO ${table} (org_id, ${fields}) SELECT $1, ${fields} FROM ${table} WHERE org_id = 'demo-org'`,
      [orgId]
    );
  }
  await query(
    env,
    `INSERT INTO staging.flat_sales
       (org_id, order_id, order_date, customer_name, customer_email, customer_city, product_cell, category, unit_price, quantity)
     SELECT $1, order_id, order_date, customer_name, customer_email, customer_city, product_cell, category, unit_price, quantity
     FROM staging.flat_sales WHERE org_id = 'demo-org'`,
    [orgId]
  );
}
