// Demonstrates the three planted bugs from lesson 19.12 on the dev branch.
// Run: node scripts/planted-bugs.mjs
import { readFileSync, existsSync } from "node:fs";
import { Client } from "pg";

if (existsSync(".dev.vars")) {
  for (const line of readFileSync(".dev.vars", "utf8").split(/\r?\n/)) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2];
  }
}
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL required");

const client = new Client({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: true },
});
client.on("error", (error) => console.error("pg client error:", error.message));
await client.connect();

// Bug 2: no forTenant means no company is set. The connector has NOBYPASSRLS,
// so FORCE RLS makes the query see nothing (fails closed). The owner role has
// BYPASSRLS, which is why the Worker must never connect as owner.
await client.query("SET ROLE stockroom_connector");
const noTenant = await client.query("SELECT COUNT(*)::int AS n FROM orders");
console.log(`bug 2 (no forTenant): connector sees ${noTenant.rows[0].n} rows -> caught by matrix`);
await client.query("RESET ROLE");

// Bug 1: WITH CHECK (true) lets a write cross the company boundary.
await client.query("DROP TABLE IF EXISTS bug_policy_check");
await client.query("CREATE TABLE bug_policy_check (id TEXT PRIMARY KEY, org_id TEXT NOT NULL)");
await client.query("ALTER TABLE bug_policy_check ENABLE ROW LEVEL SECURITY");
await client.query("ALTER TABLE bug_policy_check FORCE ROW LEVEL SECURITY");
await client.query("GRANT SELECT, INSERT ON bug_policy_check TO stockroom_connector");
await client.query(
  `CREATE POLICY tenant_isolation ON bug_policy_check FOR ALL TO PUBLIC
   USING (org_id = current_setting('app.tenant_id', true)) WITH CHECK (true)`
);
await client.query("SET ROLE stockroom_connector");
await client.query("BEGIN");
await client.query("SELECT set_config('app.tenant_id', 'org-A', true)");
await client.query("INSERT INTO bug_policy_check (id, org_id) VALUES ('bad', 'org-B')");
await client.query("COMMIT");
console.log("bug 1 (WITH CHECK true): cross-company insert SUCCEEDED -> caught by matrix");
await client.query("RESET ROLE");

await client.query("DROP POLICY tenant_isolation ON bug_policy_check");
await client.query(
  `CREATE POLICY tenant_isolation ON bug_policy_check FOR ALL TO PUBLIC
   USING (org_id = current_setting('app.tenant_id', true))
   WITH CHECK (org_id = current_setting('app.tenant_id', true))`
);
await client.query("SET ROLE stockroom_connector");
await client.query("BEGIN");
await client.query("SELECT set_config('app.tenant_id', 'org-A', true)");
try {
  await client.query("INSERT INTO bug_policy_check (id, org_id) VALUES ('bad2', 'org-B')");
  await client.query("COMMIT");
  console.log("ERROR: fixed policy still allowed the insert");
  process.exitCode = 1;
} catch {
  await client.query("ROLLBACK");
  console.log("fixed WITH CHECK: cross-company insert REFUSED");
}
await client.query("RESET ROLE");
await client.query("DROP TABLE bug_policy_check");

// Bug 3: RLS hides the other company even when a query forgets org_id, so a
// data matrix cannot catch it. scripts/query-check.mjs does.
await client.query("SET ROLE stockroom_connector");
await client.query("BEGIN");
await client.query("SELECT set_config('app.tenant_id', 'demo-org', true)");
const missingFilter = await client.query("SELECT COUNT(*)::int AS n FROM orders");
await client.query("COMMIT");
console.log(`bug 3 (missing org_id filter): RLS still returns only ${missingFilter.rows[0].n} demo rows -> matrix CANNOT catch it; scripts/query-check.mjs does`);
await client.query("RESET ROLE");
await client.end();
