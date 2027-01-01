import { readFileSync, existsSync } from "node:fs";
let failed = false;
const check = (path, required) => {
  if (!existsSync(path)) { failed = true; console.error(`FAIL missing ${path}`); return; }
  const text = readFileSync(path, "utf8").toLowerCase();
  for (const token of required) {
    if (!text.includes(token.toLowerCase())) { failed = true; console.error(`FAIL ${path} missing ${token}`); }
  }
};
check("wrangler.jsonc", ['"env"', '"staging"', '"name": "learn-mcp-step-18-staging"', '"observability"']);
check("package.json", ['"deploy:staging"', '"deploy:production"', '"smoke"']);
check("scripts/smoke.mjs", ["SMOKE_URL", "SMOKE_TOKEN", "tools/list", "get_company_settings"]);
check("TEST-PLAN.md", ["claude.ai", "Claude Desktop", "ChatGPT", "get_sales_summary", "cancel_report"]);
check("RELEASE.md", ["npm run deploy:staging", "wrangler rollback", "gradual"]);
check(".github/workflows/ci.yml", ["deploy-staging", "eval-staging", "deploy-production", "85%", "production-gate"]);
if (failed) process.exit(1);
console.log("check-release passed: staging/production environments, CI/CD gates, smoke test, cross-client plan and rollback docs.");
