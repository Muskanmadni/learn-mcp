// No tool may accept a company or user id as input. Those come only from the
// verified token via TenantContext. Only inputSchema blocks are checked.
// Run: node scripts/check-tools.mjs
import { readdirSync, readFileSync } from "node:fs";

let failed = false;
for (const file of readdirSync("src").filter((f) => f.endsWith(".ts"))) {
  const source = readFileSync(`src/${file}`, "utf8");
  if (!source.includes("registerTool(")) continue;
  for (const match of source.matchAll(/inputSchema:\s*z\.object\(\{([\s\S]*?)\}\)/g)) {
    if (/^\s*(org_id|orgId|userId):/m.test(match[1])) {
      failed = true;
      console.error(`FAIL ${file}: an inputSchema accepts a company or user id`);
    }
  }
}
if (failed) process.exit(1);
console.log("check-tools passed: no tool input takes a company or user id.");
