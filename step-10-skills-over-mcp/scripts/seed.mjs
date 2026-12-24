// Copies the demo company's sales into your own signed-in company.
// Run: SEED_ORG_ID=org_xxx node scripts/seed.mjs   (or pass it as the first argument)
import { readFileSync, existsSync } from "node:fs";
import { Client } from "pg";

if (existsSync(".dev.vars")) {
  for (const line of readFileSync(".dev.vars", "utf8").split(/\r?\n/)) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2];
  }
}

const orgId = process.argv[2] ?? process.env.SEED_ORG_ID;
if (!process.env.DATABASE_URL || !orgId) {
  throw new Error("DATABASE_URL and a target org id are required.");
}

const client = new Client({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: true },
});
client.on("error", (error) => console.error("pg client error:", error.message));
await client.connect();
await client.query("BEGIN");
// FORCE RLS applies to the owner, so this script sets the company too.
await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
try {
  for (const table of ["order_items", "orders", "products", "categories", "customers"]) {
    await client.query(`DELETE FROM ${table} WHERE org_id = $1`, [orgId]);
  }
  await client.query("DELETE FROM staging.flat_sales WHERE org_id = $1", [orgId]);

  const columns = {
    customers: "customer_id, name, email, city",
    categories: "category_id, name",
    products: "product_id, name, category_id, list_price",
    orders: "order_id, customer_id, order_date",
    order_items: "order_id, line_no, product_id, quantity, unit_price",
  };
  for (const [table, fields] of Object.entries(columns)) {
    await client.query(
      `INSERT INTO ${table} (org_id, ${fields})
       SELECT $1, ${fields} FROM ${table} WHERE org_id = 'demo-org'`,
      [orgId]
    );
  }
  await client.query(
    `INSERT INTO staging.flat_sales
       (org_id, order_id, order_date, customer_name, customer_email, customer_city, product_cell, category, unit_price, quantity)
     SELECT $1, order_id, order_date, customer_name, customer_email, customer_city, product_cell, category, unit_price, quantity
     FROM staging.flat_sales WHERE org_id = 'demo-org'`,
    [orgId]
  );
  await client.query("COMMIT");
  console.log(`Seeded org ${orgId}.`);
} catch (error) {
  await client.query("ROLLBACK");
  throw error;
} finally {
  await client.end();
}
