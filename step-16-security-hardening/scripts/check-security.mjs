import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
let failed = false;
const check = (path, required) => {
  const text = readFileSync(path, "utf8");
  for (const token of required) {
    if (!text.includes(token)) { failed = true; console.error(`FAIL ${path} missing ${token}`); }
  }
};
check("src/security.ts", ["assertTokenForThisServer", "installToolGuards", "writeAudit", "UNTRUSTED_DATA_NOTICE", "requireScopes"]);
check("src/confirmation.ts", ["createRequestStateCodec", "inputRequired", "acceptedContent", "bind:", "ttlSeconds", "fingerprint"]);
check("src/index.ts", ["assertTokenForThisServer(", "installToolGuards(", "DESTRUCTIVE_TOOLS", "maxToolInputElements: 200"]);
check("db/migrations/0013_audit.sql", ["audit_log", "FORCE ROW LEVEL SECURITY", "current_setting('app.tenant_id', true)"]);
check("SECURITY.md", ["## Threat model", "Token audience", "Prompt injection", "Sealed requestState", "## Tests"]);

// Secret hygiene: no live secret literals in step source/config files.
const forbidden = [/npg_[A-Za-z0-9]{10,}/, /BETTER_AUTH_SECRET=[0-9a-f]{20,}/, /REQUEST_STATE_KEY=[0-9a-f]{20,}/, /-----BEGIN PRIVATE KEY-----/];
function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", ".wrangler", "dist", "dist-widgets"].includes(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (full.replace(/\\/g, "/") !== "scripts/check-security.mjs" && (/\.(ts|tsx|mjs|json|jsonc|sql|md|example)$/.test(entry.name) || entry.name === ".dev.vars.example")) {
      const text = readFileSync(full, "utf8");
      for (const pattern of forbidden) {
        if (pattern.test(text)) { failed = true; console.error(`FAIL possible secret in ${full}`); }
      }
    }
  }
}
walk(".");
if (failed) process.exit(1);
console.log("check-security passed: token guards, sealed confirmations, audit log, untrusted output and secret hygiene.");
