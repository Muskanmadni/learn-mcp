import { forTenant, query } from "./db.js";
import type { TenantContext } from "./tenant.js";

/**
 * A newly signed-in company gets demo sales data AND the demo policy passages
 * (including embeddings), so the search tools have something to find.
 *
 * FORCE RLS means the connector cannot read demo-org rows while its tenant is
 * the new company, so read demo rows in one transaction and write copies in
 * the new company's transaction. Never overwrite real data.
 */
const COLUMNS: Record<string, string> = {
  customers: "customer_id, name, email, city",
  categories: "category_id, name",
  products: "product_id, name, category_id, list_price, description",
  orders: "order_id, customer_id, order_date",
  order_items: "order_id, line_no, product_id, quantity, unit_price",
};
const FLAT_COLUMNS =
  "order_id, order_date, customer_name, customer_email, customer_city, product_cell, category, unit_price, quantity";

export async function ensureSeeded(env: Env, ctx: TenantContext): Promise<void> {
  const orgId = ctx.orgId;
  if (orgId === "demo-org") return;

  const orders = await query<{ one: number }>(env, "SELECT 1 AS one FROM orders WHERE org_id=$1 LIMIT 1", [orgId], orgId);
  const passages = await query<{ one: number }>(
    env,
    "SELECT 1 AS one FROM policy_passages WHERE org_id=$1 LIMIT 1",
    [orgId],
    orgId
  );
  if (orders.length > 0 && passages.length > 0) return;

  const demo = await forTenant(env, "demo-org", async (client) => {
    const data: Record<string, Record<string, unknown>[]> = {};
    for (const [table, fields] of Object.entries(COLUMNS)) {
      const result = await client.query(`SELECT ${fields} FROM ${table} WHERE org_id=$1`, ["demo-org"]);
      data[table] = result.rows;
    }
    const flat = await client.query(`SELECT ${FLAT_COLUMNS} FROM staging.flat_sales WHERE org_id=$1`, ["demo-org"]);
    data.flat = flat.rows;
    const docs = await client.query(
      "SELECT document_id, title FROM policy_documents WHERE org_id=$1",
      ["demo-org"]
    );
    data.documents = docs.rows;
    const policyRows = await client.query(
      "SELECT document_id, line, content, embedding::text AS embedding FROM policy_passages WHERE org_id=$1",
      ["demo-org"]
    );
    data.passages = policyRows.rows;
    const productVectors = await client.query(
      "SELECT product_id, description, description_embedding::text AS embedding FROM products WHERE org_id=$1 AND description_embedding IS NOT NULL",
      ["demo-org"]
    );
    data.productEmbeddings = productVectors.rows;
    return data;
  });

  await forTenant(env, ctx, async (client) => {
    if (orders.length === 0) {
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
    }

    if (passages.length === 0) {
      for (const row of demo.documents ?? []) {
        await client.query(
          "INSERT INTO policy_documents (org_id, document_id, title) VALUES ($1,$2,$3) ON CONFLICT (org_id, document_id) DO NOTHING",
          [orgId, row.document_id, row.title]
        );
      }
      for (const row of demo.passages ?? []) {
        await client.query(
          "INSERT INTO policy_passages (org_id, document_id, line, content, embedding) VALUES ($1,$2,$3,$4,$5::vector) ON CONFLICT (org_id, document_id, line) DO NOTHING",
          [orgId, row.document_id, row.line, row.content, row.embedding]
        );
      }
      for (const row of demo.productEmbeddings ?? []) {
        await client.query(
          "UPDATE products SET description=$2, description_embedding=$3::vector WHERE org_id=$1 AND product_id=$4",
          [orgId, row.description, row.embedding, row.product_id]
        );
      }
    }
  });
}
