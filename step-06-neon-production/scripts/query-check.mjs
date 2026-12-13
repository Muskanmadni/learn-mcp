// Static check: every business SQL string must mention org_id. RLS protects
// data even when a filter is missing, so only this check catches bug 3.
// Run: node scripts/query-check.mjs
import { readFileSync } from "node:fs";

const files = ["src/production.ts", "src/sales.ts"];
let checked = 0;
let failed = false;

for (const file of files) {
  const source = readFileSync(file, "utf8");
  const strings = [...source.matchAll(/`([\s\S]*?)`/g)].map((match) => match[1]);
  for (const sql of strings) {
    if (!/\b(SELECT|INSERT|UPDATE|DELETE)\b/i.test(sql)) continue;
    if (/information_schema|pg_catalog|schema_migrations/i.test(sql)) continue;
    checked++;
    if (!/org_id/i.test(sql)) {
      failed = true;
      console.error(`FAIL ${file}: business SQL without org_id:\n${sql.trim().slice(0, 160)}`);
    }
  }
}

if (failed) process.exit(1);
console.log(`query-check passed: ${checked} business SQL strings all mention org_id.`);
