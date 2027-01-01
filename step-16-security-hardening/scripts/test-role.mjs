// Creates a NOBYPASSRLS role for local tests, so Hyperdrive's local connection
// behaves like the production connector role. Password comes from env only.
import { readFileSync, existsSync } from "node:fs";
import { Client } from "pg";

if (existsSync(".dev.vars")) {
  for (const line of readFileSync(".dev.vars", "utf8").split(/\r?\n/)) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2];
  }
}
if (!process.env.DATABASE_URL || !process.env.TEST_ROLE_PASSWORD) {
  throw new Error("DATABASE_URL and TEST_ROLE_PASSWORD are required.");
}
const password = process.env.TEST_ROLE_PASSWORD;
if (!/^[0-9a-f]+$/.test(password)) throw new Error("Password must be hex.");

const client = new Client({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: true },
});
client.on("error", (error) => console.error("pg client error:", error.message));
await client.connect();
await client.query(`
  DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='stockroom_test') THEN
      CREATE ROLE stockroom_test NOLOGIN NOBYPASSRLS;
    END IF;
  END $$;
`);
await client.query(`ALTER ROLE stockroom_test LOGIN PASSWORD '${password}'`);
await client.query("GRANT USAGE ON SCHEMA public, staging TO stockroom_test");
for (const table of ["customers", "categories", "products", "orders", "order_items"]) {
  await client.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ${table} TO stockroom_test`);
}
await client.query("GRANT SELECT, INSERT, UPDATE, DELETE ON staging.flat_sales TO stockroom_test");
await client.query("GRANT SELECT, INSERT, UPDATE, DELETE ON tenants, company_settings TO stockroom_test");
await client.query("GRANT SELECT, INSERT, UPDATE, DELETE ON policy_documents, policy_passages TO stockroom_test");
await client.query("GRANT USAGE, SELECT ON SEQUENCE staging.flat_sales_row_id_seq TO stockroom_test");
await client.end();
console.log("test role ready");
