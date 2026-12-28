import { Client } from "pg";
const c = new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: true } });
await c.connect();
await c.query(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='stockroom_connector') THEN CREATE ROLE stockroom_connector NOLOGIN NOBYPASSRLS; END IF; END $$;`);
await c.query("GRANT USAGE ON SCHEMA public, staging TO stockroom_connector");
for (const t of ["customers","categories","products","orders","order_items","staging.flat_sales","tenants","company_settings","policy_documents","policy_passages"]) {
  await c.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ${t} TO stockroom_connector`);
}
await c.end();
console.log("role ready");
