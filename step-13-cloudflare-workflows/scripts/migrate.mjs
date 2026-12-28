// Applies db/migrations/*.sql in order, exactly once, and records what ran.
// Run from this folder: node scripts/migrate.mjs
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { Client } from "pg";

if (existsSync(".dev.vars")) {
  for (const line of readFileSync(".dev.vars", "utf8").split(/\r?\n/)) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2];
  }
}

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required (.dev.vars or env).");

const client = new Client({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: true },
});
client.on("error", (error) => console.error("pg client error:", error.message));

await client.connect();
// FORCE RLS applies to the owner too: seed/migration writers must set a company.
await client.query("SELECT set_config('app.tenant_id', 'demo-org', false)");
await client.query(
  "CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())"
);

const files = readdirSync("db/migrations").filter((file) => file.endsWith(".sql")).sort();
for (const file of files) {
  const applied = await client.query("SELECT 1 FROM schema_migrations WHERE name = $1", [file]);
  if (applied.rowCount) {
    console.log(`skip ${file} (already applied)`);
    continue;
  }
  await client.query("BEGIN");
  try {
    await client.query(readFileSync(`db/migrations/${file}`, "utf8"));
    await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [file]);
    await client.query("COMMIT");
    console.log(`applied ${file}`);
  } catch (error) {
    await client.query("ROLLBACK");
    throw new Error(`${file} failed: ${error.message}`);
  }
}
await client.end();
console.log("Migrations complete.");
