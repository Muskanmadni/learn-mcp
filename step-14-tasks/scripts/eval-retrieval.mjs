// Measures retrieval with a fixed question set. Uses the real bge-m3 model by
// default; USE_TEST_EMBEDDER=true picks the deterministic offline embedder for CI.
import { readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Client } from "pg";

for (const line of (existsSync(".dev.vars") ? readFileSync(".dev.vars", "utf8") : "").split(/\r?\n/)) {
  const match = /^([A-Z0-9_]+)=(.*)$/.exec(line);
  if (match && !process.env[match[1]]) process.env[match[1]] = match[2];
}
if (!process.env.DATABASE_URL || !process.env.ENTERPRISE_DATABASE_URL) {
  throw new Error("DATABASE_URL (shared) and ENTERPRISE_DATABASE_URL are required.");
}

const THRESHOLD = 0.48;
const questions = JSON.parse(readFileSync("evals/retrieval.json", "utf8"));

function testEmbed(text) {
  const vector = new Array(1024).fill(0);
  for (const word of text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)) {
    let hash = 2166136261;
    for (const char of word) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
    vector[(hash >>> 0) % 1024] += 1;
  }
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0)) || 1;
  return vector.map((value) => value / norm);
}

let token;
if (process.env.USE_TEST_EMBEDDER !== "true") {
  token = process.env.WORKERS_AI_API_TOKEN;
  if (!token) {
    for (const path of [
      join(homedir(), ".config", ".wrangler", "config", "default.toml"),
      join(homedir(), "AppData", "Roaming", "xdg.config", ".wrangler", "config", "default.toml"),
    ]) {
      if (!existsSync(path)) continue;
      const line = readFileSync(path, "utf8").split(/\r?\n/).find((row) => /^oauth_token\s*=/.test(row.trim()));
      token = line?.split("=").slice(1).join("=").trim().replace(/^"|"$/g, "");
      if (token) break;
    }
  }
  if (!token) throw new Error("No Workers AI token for the measured run.");
}

async function embed(text) {
  if (process.env.USE_TEST_EMBEDDER === "true") return testEmbed(text);
  const response = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID}/ai/run/@cf/baai/bge-m3`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ text: [text] }),
    }
  );
  const json = await response.json();
  const vector = json.result?.data?.[0] ?? json.data?.[0];
  if (!vector || vector.length !== 1024) throw new Error("Workers AI returned no 1024-dimension vector.");
  return vector;
}

const clients = {
  "demo-org": new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: true } }),
  "ent-org": new Client({ connectionString: process.env.ENTERPRISE_DATABASE_URL, ssl: { rejectUnauthorized: true } }),
};
for (const client of Object.values(clients)) await client.connect();

let foundTop3 = 0;
let correctAbstentions = 0;
let answered = 0;
let offTopic = 0;
for (const item of questions) {
  const vector = await embed(item.question);
  const result = await clients[item.org].query(
    `SELECT document_id, line, 1 - (embedding <=> $2::vector) AS similarity
     FROM policy_passages WHERE org_id=$1
     ORDER BY embedding <=> $2::vector LIMIT 3`,
    [item.org, `[${vector.join(",")}]`]
  );
  const hits = result.rows.filter((row) => row.similarity >= THRESHOLD);
  if (item.expect === "abstain") {
    offTopic++;
    if (hits.length === 0) correctAbstentions++;
    console.log(`${item.org} ABSTAIN ${hits.length === 0 ? "PASS" : "FAIL"}: ${item.question}`);
  } else {
    answered++;
    const ok = hits.some((row) => row.document_id === item.expect.document && row.line === item.expect.line);
    if (ok) foundTop3++;
    console.log(`${item.org} FOUND ${ok ? "PASS" : "FAIL"}: ${item.question} -> ${hits.map((row) => `${row.document_id}:${row.line}`).join(", ")}`);
  }
}
for (const client of Object.values(clients)) await client.end();

console.log(`\nfound-in-top-three: ${foundTop3}/${answered}`);
console.log(`correct abstentions: ${correctAbstentions}/${offTopic}`);
console.log(`threshold: ${THRESHOLD}`);
if (foundTop3 < 6 || correctAbstentions < 2) process.exit(1);
