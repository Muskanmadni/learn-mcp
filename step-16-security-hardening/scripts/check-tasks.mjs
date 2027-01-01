import { readFileSync } from "node:fs";
const wf = readFileSync("src/report-workflow.ts", "utf8");
const proto = readFileSync("src/task-protocol.ts", "utf8");
const tools = readFileSync("src/reports.ts", "utf8");
const cancel = readFileSync("src/report-cancel.ts", "utf8");
let failed = false;
for (const step of ["read_orders", "compute_totals", "settle", "save_report", "request_confirmation", "wait_approval", "publish"]) {
  if (!wf.includes(`"${step}"`)) { failed = true; console.error(`FAIL missing workflow step ${step}`); }
}
for (const method of ['"tools/call"', '"tasks/get"', '"tasks/result"', '"tasks/update"', '"tasks/cancel"', '"tasks/list"', '"server/discover"']) {
  if (!proto.includes(method)) { failed = true; console.error(`FAIL missing protocol method ${method}`); }
}
for (const required of ['"io.modelcontextprotocol/tasks"', "resultType", "inputRequests", "Unknown task.", "isMember("]) {
  if (!proto.includes(required)) { failed = true; console.error(`FAIL task-protocol missing ${required}`); }
}
for (const required of ["terminate()", "markCancelled(", "canManageReport("]) {
  if (!cancel.includes(required)) { failed = true; console.error(`FAIL report-cancel missing ${required}`); }
}
for (const tool of ["generate_sales_report", "start_sales_report", "get_report_status", "approve_report", "cancel_report"]) {
  if (!tools.includes(`"${tool}"`)) { failed = true; console.error(`FAIL missing tool ${tool}`); }
}
if (failed) process.exit(1);
console.log("check-tasks passed: seven workflow steps, six Tasks methods, elicitation, cancellation and five tools.");
