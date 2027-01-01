import { readFileSync, existsSync } from "node:fs";
let failed = false;
const check = (path, required) => {
  if (!existsSync(path)) { failed = true; console.error(`FAIL missing ${path}`); return; }
  const text = readFileSync(path, "utf8");
  for (const token of required) {
    if (!text.includes(token)) { failed = true; console.error(`FAIL ${path} missing ${token}`); }
  }
};
check("src/observability.ts", ["logStructured", "withSpan", "ALLOWED_ATTRS", "span_kind"]);
check("src/security.ts", ['logStructured("mcp.tool"', "writeAudit"]);
check("src/db.ts", ['withSpan("neon.query"']);
check("src/event-outbox.ts", ['withSpan("queue.publish"']);
check("src/reports.ts", ["withSpan(", '"workflow.create"']);
check("src/queue-consumer.ts", ['logStructured("queue.consumer"']);
check("src/event-delivery.ts", ['logStructured("queue.consumer"']);
check("wrangler.jsonc", ['"observability"', '"enabled": true']);
check("OBSERVABILITY.md", ["mcp.tool", "Traces", "audit_log", "Never log"]);
check("ARCHITECTURE.md", ["## Boundaries", "What the automated check cannot catch"]);
check("scripts/check-architecture.sh", ["set -eu", "check-architecture.mjs"]);
check(".github/workflows/ci.yml", ["npm run typecheck", "check-architecture.sh", "npm test"]);
check("scripts/evals.mjs", ["tools/list", "mcp_servers", "tool_use", "results-auto.md", "results-manual.md"]);
const cases = JSON.parse(readFileSync("evals/cases.json", "utf8"));
if (cases.length !== 30) { failed = true; console.error(`FAIL evals/cases.json has ${cases.length} cases, expected 30`); }
if (failed) process.exit(1);
console.log("check-observability passed: structured logs, spans, CI, architecture check and 30 eval cases.");
