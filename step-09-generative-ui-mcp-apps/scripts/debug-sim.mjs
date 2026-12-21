import { readFileSync } from "node:fs";
import { Client } from "pg";
const questions = JSON.parse(readFileSync("evals/retrieval.json", "utf8"));
const clients = {
  "demo-org": new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: true } }),
  "ent-org": new Client({ connectionString: process.env.ENTERPRISE_DATABASE_URL, ssl: { rejectUnauthorized: true } }),
};
for (const client of Object.values(clients)) await client.connect();
for (const item of questions) {
  const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID}/ai/run/@cf/baai/bge-m3`, {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.WORKERS_AI_API_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ text: [item.question] }),
  });
  const j = await r.json();
  const v = j.result?.data?.[0] ?? j.data?.[0];
  const res = await clients[item.org].query(
    "SELECT document_id, line, 1 - (embedding <=> $2::vector) AS sim FROM policy_passages WHERE org_id=$1 ORDER BY embedding <=> $2::vector LIMIT 1",
    [item.org, `[${v.join(",")}]`]
  );
  console.log(`${item.org} ${res.rows[0].sim.toFixed(3)} ${res.rows[0].document_id}:${res.rows[0].line} | ${item.question} | expected ${JSON.stringify(item.expect)}`);
}
for (const client of Object.values(clients)) await client.end();
