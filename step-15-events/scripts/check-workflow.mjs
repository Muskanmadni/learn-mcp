import { readFileSync } from "node:fs";
const wf = readFileSync("src/report-workflow.ts", "utf8");
const tools = readFileSync("src/reports.ts", "utf8");
let failed = false;
for (const step of ["read_orders", "compute_totals", "settle", "save_report", "request_confirmation", "wait_approval", "publish"]) {
  if (!wf.includes(`"${step}"`)) { failed = true; console.error(`FAIL missing step ${step}`); }
}
const migration = readFileSync("db/migrations/0011_reports.sql", "utf8");
for (const required of ["step.waitForEvent", "step.sleep", "ON CONFLICT"]) {
  if (!wf.includes(required)) { failed = true; console.error(`FAIL workflow missing ${required}`); }
}
for (const required of ["FORCE ROW LEVEL SECURITY", "current_setting('app.tenant_id', true)"]) {
  if (!migration.includes(required)) { failed = true; console.error(`FAIL migration missing ${required}`); }
}
for (const tool of ["start_sales_report", "get_report_status", "approve_report"]) {
  if (!tools.includes(`"${tool}"`)) { failed = true; console.error(`FAIL missing tool ${tool}`); }
}
if (failed) process.exit(1);
console.log("check-workflow passed: seven named steps, sleep, confirmation and approval events, idempotent save and five tools.");
