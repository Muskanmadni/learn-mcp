import { readFileSync } from "node:fs";
import { Client } from "pg";
const vector = JSON.parse(readFileSync("evals/retrieval.json", "utf8"))[0];
const client = new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: true } });
await client.connect();
await client.query("SELECT set_config('app.tenant_id', 'demo-org', false)");
const result = await client.query(
  `EXPLAIN SELECT document_id, line FROM policy_passages WHERE org_id='demo-org'
   ORDER BY embedding <=> '[0.01,0.02,0.03]'::vector LIMIT 3`
);
console.log(result.rows.map((row) => row["QUERY PLAN"] ?? row["query plan"] ?? JSON.stringify(row)).join("\n"));
await client.end();
