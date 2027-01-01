// Enforces ARCHITECTURE.md. Fails naming the rule, file and line on a crossing.
// Cannot catch semantic mistakes (missing WHERE clauses, stale authority), which
// are covered by the cross-tenant and security tests.
import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

let failed = false;
const fail = (rule, file, line, text) => {
  failed = true;
  console.error(`FAIL [${rule}] ${file}:${line}: ${text.trim()}`);
};

for (const dir of ["src", "widgets", "test", "evals", "scripts", "db/migrations"]) {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    failed = true;
    console.error(`FAIL [required-folder] missing ${dir}`);
  }
}

function files(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = join(dir, e.name);
    return e.isDirectory() ? files(full) : [full.replace(/\\/g, "/")];
  });
}

const source = files("src").concat(files("widgets"));
for (const file of source) {
  const lines = readFileSync(file, "utf8").split(/\r?\n/);
  lines.forEach((line, index) => {
    const n = index + 1;
    if (/import\s+(?!type\b)[^;]*\bfrom\s+["']pg["']/.test(line) && file !== "src/db.ts") {
      fail("db-driver-only-in-db.ts", file, n, line);
    }
    if (/set_config\s*\(/.test(line) && file !== "src/db.ts") {
      fail("tenant-set-config-only-in-db.ts", file, n, line);
    }
    if (/env\.(BETTER_AUTH_SECRET|REQUEST_STATE_KEY|DATABASE_URL)\b/.test(line) &&
        !["src/auth.ts", "src/confirmation.ts"].includes(file)) {
      fail("secrets-only-in-auth-and-confirmation", file, n, line);
    }
    if (/createRequestStateCodec\s*\(/.test(line) && file !== "src/confirmation.ts") {
      fail("sealed-state-only-in-confirmation.ts", file, n, line);
    }
    if (/requireScopes\s*\(/.test(line) && file !== "src/security.ts") {
      fail("scopes-only-in-security.ts", file, n, line);
    }
  });
}

// Tool input schemas (files that call registerTool) must never expose orgId/userId.
for (const file of files("src")) {
  const lines = readFileSync(file, "utf8").split(/\r?\n/);
  if (!lines.some((l) => l.includes("registerTool("))) continue;
  lines.forEach((line, index) => {
    if (!line.includes("inputSchema:")) return;
    for (let j = index + 1; j < Math.min(lines.length, index + 25); j++) {
      if (/registerTool\(|annotations:|outputSchema:/.test(lines[j])) break;
      if (/^\s*(orgId|userId)\s*:/.test(lines[j])) {
        fail("no-orgId-or-userId-in-tool-input", file, j + 1, lines[j]);
      }
    }
  });
}

if (failed) process.exit(1);
console.log("check-architecture passed: db driver, set_config, secrets, sealed state, scopes and tool inputs respect ARCHITECTURE.md.");
