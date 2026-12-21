// Self-contained widget check: no CDN scripts, all three bundles present,
// and each app tool declares its ui:// resource.
import { readFileSync, existsSync } from "node:fs";
let failed = false;
for (const name of ["orders-table", "sales-chart", "order-form"]) {
  const path = `dist-widgets/${name}.html`;
  if (!existsSync(path)) { failed = true; console.error(`FAIL ${path} missing (run npm run build:widgets)`); continue; }
  const html = readFileSync(path, "utf8");
  if (!html.includes('id="root"') || !html.includes("<script>")) { failed = true; console.error(`FAIL ${name} bundle`); }
  if (/<script[^>]+src=/.test(html)) { failed = true; console.error(`FAIL ${name} loads an external script`); }
}
const production = readFileSync("src/production.ts", "utf8");
for (const uri of ["orders-table", "sales-chart", "order-form"]) {
  if (!production.includes(`ui://widgets/${uri}.html`)) { failed = true; console.error(`FAIL tool link for ${uri}`); }
}
if (failed) process.exit(1);
console.log("check-widgets passed: three self-contained bundles linked to their tools.");
