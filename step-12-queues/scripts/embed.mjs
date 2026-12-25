// Loads policy passages and product descriptions into whichever Neon database
// DATABASE_URL points to. Uses the real Workers AI model via the Cloudflare API.
// Env: DATABASE_URL (owner), CLOUDFLARE_ACCOUNT_ID, optional WORKERS_AI_API_TOKEN,
// TARGET_ORG (default demo-org), and a wrangler OAuth token in the default profile.
import { readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Client } from "pg";

for (const line of (existsSync(".dev.vars") ? readFileSync(".dev.vars", "utf8") : "").split(/\r?\n/)) {
  const match = /^([A-Z0-9_]+)=(.*)$/.exec(line);
  if (match && !process.env[match[1]]) process.env[match[1]] = match[2];
}

const org = process.env.TARGET_ORG ?? "demo-org";
if (!process.env.DATABASE_URL || !process.env.CLOUDFLARE_ACCOUNT_ID) {
  throw new Error("DATABASE_URL and CLOUDFLARE_ACCOUNT_ID are required.");
}

let token = process.env.WORKERS_AI_API_TOKEN;
if (!token) {
  const candidates = [
    join(homedir(), ".config", ".wrangler", "config", "default.toml"),
    join(homedir(), "AppData", "Roaming", "xdg.config", ".wrangler", "config", "default.toml"),
  ];
  for (const configPath of candidates) {
    if (!existsSync(configPath)) continue;
    const line = readFileSync(configPath, "utf8")
      .split(/\r?\n/)
      .find((row) => /^oauth_token\s*=/.test(row.trim()));
    token = line?.split("=").slice(1).join("=").trim().replace(/^"|"$/g, "");
    if (token) break;
  }
}
if (!token) throw new Error("No Workers AI token. Set WORKERS_AI_API_TOKEN in your shell/.dev.vars (git-ignored).");

async function embed(texts) {
  const response = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID}/ai/run/@cf/baai/bge-m3`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ text: texts }),
    }
  );
  const json = await response.json();
  const vectors = json.result?.data ?? json.data;
  if (!Array.isArray(vectors) || vectors.length !== texts.length) {
    throw new Error(`Workers AI failed: ${JSON.stringify(json).slice(0, 200)}`);
  }
  for (const vector of vectors) {
    if (vector.length !== 1024) throw new Error(`Expected 1024 dimensions, got ${vector.length}.`);
  }
  return vectors;
}

const policies = {
  "demo-org": {
    "discount-policy": {
      title: "Discount policy",
      content: `1. A standard customer may receive a discount of up to 10 percent on orders above 10000.
2. A new customer may receive a discount of up to 15 percent on their first order.
3. Discounts above 10 percent require approval from a manager.
4. Seasonal promotions may reach 20 percent when the campaign is approved in writing.
5. Discounts can never be combined with free shipping unless the campaign says so.`,
    },
    "returns-policy": {
      title: "Returns policy",
      content: `1. Unopened goods may be returned within 30 days of delivery.
2. Opened goods may be returned within 7 days if they are undamaged.
3. Refunds are issued to the original payment method within 14 days.
4. Custom orders cannot be returned once packing has started.
5. Return shipping is paid by the customer unless the item arrived damaged.`,
    },
    "credit-terms": {
      title: "Credit terms",
      content: `1. Approved business customers receive 30 day payment terms.
2. A credit limit is reviewed every six months.
3. Invoices overdue by more than 15 days pause new credit orders.
4. A disputed invoice must be reported within 10 days of the statement.
5. A customer with two overdue invoices moves to prepayment.`,
    },
  },
  "ent-org": {
    "discount-policy": {
      title: "Enterprise discount policy",
      content: `1. A standard customer may receive a discount of up to 5 percent on orders above 10000.
2. A new customer may receive a discount of up to 10 percent on their first order.
3. Discounts above 5 percent require approval from a director.
4. Seasonal promotions may reach 15 percent when the campaign is approved in writing.
5. Discounts can never be combined with free shipping unless the campaign says so.`,
    },
    "returns-policy": {
      title: "Enterprise returns policy",
      content: `1. Unopened goods may be returned within 60 days of delivery.
2. Opened goods may be returned within 14 days if they are undamaged.
3. Refunds are issued within 21 days to the original payment method.
4. Custom orders cannot be returned once packing has started.
5. Return shipping is paid by the customer unless the item arrived damaged.`,
    },
    "credit-terms": {
      title: "Enterprise credit terms",
      content: `1. Approved enterprise customers receive 45 day payment terms.
2. A credit limit is reviewed every three months.
3. Invoices overdue by more than 10 days pause new credit orders.
4. A disputed invoice must be reported within 5 days of the statement.
5. A customer with two overdue invoices moves to prepayment.`,
    },
  },
}[org];

if (!policies) throw new Error(`No policies defined for org ${org}.`);

const client = new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: true } });
client.on("error", (error) => console.error("pg client error:", error.message));
await client.connect();
await client.query("SELECT set_config('app.tenant_id', $1, false)", [org]);

const allTexts = [];
for (const doc of Object.values(policies)) {
  for (const line of doc.content.split(/\r?\n/)) {
    if (/^\d+\./.test(line.trim())) allTexts.push(line.trim());
  }
}
const productRows = await client.query("SELECT product_id, description FROM products WHERE org_id=$1 AND description IS NOT NULL", [org]);
for (const row of productRows.rows) allTexts.push(row.description);

console.log(`Embedding ${allTexts.length} passages and descriptions with bge-m3...`);
const allVectors = await embed(allTexts);
let offset = 0;

for (const [documentId, doc] of Object.entries(policies)) {
  await client.query("DELETE FROM policy_passages WHERE org_id=$1 AND document_id=$2", [org, documentId]);
  await client.query(
    `INSERT INTO policy_documents (org_id, document_id, title) VALUES ($1,$2,$3)
     ON CONFLICT (org_id, document_id) DO UPDATE SET title=EXCLUDED.title, updated_at=now()`,
    [org, documentId, doc.title]
  );
  const lines = doc.content.split(/\r?\n/).map((text, index) => ({ line: index + 1, text: text.trim() })).filter((item) => /^\d+\./.test(item.text));
  for (const item of lines) {
    await client.query(
      "INSERT INTO policy_passages (org_id, document_id, line, content, embedding) VALUES ($1,$2,$3,$4,$5::vector)",
      [org, documentId, item.line, item.text, `[${allVectors[offset++].join(",")}]`]
    );
  }
}
for (const row of productRows.rows) {
  await client.query("UPDATE products SET description_embedding=$2::vector WHERE org_id=$1 AND product_id=$3", [
    org,
    `[${allVectors[offset++].join(",")}]`,
    row.product_id,
  ]);
}
await client.end();
console.log(`Embedded and loaded ${org}.`);
