// Registers the enterprise test company in whichever database DATABASE_URL points to.
import { readFileSync, existsSync } from "node:fs";
import { Client } from "pg";

if (existsSync(".dev.vars")) {
  for (const line of readFileSync(".dev.vars", "utf8").split(/\r?\n/)) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2];
  }
}
const client = new Client({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: true },
});
await client.connect();
await client.query(
  "INSERT INTO tenants (org_id, tier, database_binding) VALUES ('ent-org','enterprise','HYPERDRIVE_ENTERPRISE') ON CONFLICT (org_id) DO UPDATE SET tier='enterprise', database_binding='HYPERDRIVE_ENTERPRISE'"
);
await client.end();
console.log("tenant registered");
