// Generates the D1/SQLite migration from the exact same plugins the Worker uses.
// Run: node scripts/generate-schema.mjs > migrations/0001_auth.sql
import { writeFileSync } from "node:fs";
import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { getAuthTables } from "@better-auth/core/db";
import { jwt, organization } from "better-auth/plugins";

const options = {
  plugins: [
    jwt({ disableSettingJwtHeader: true }),
    organization(),
    mcp({
      loginPage: "/sign-in",
      consentPage: "/consent",
      resource: "https://learn-mcp-step-04.muskanmadni153.workers.dev/mcp",
    }),
    cimd({ fetchClientMetadataResource: async (input, init) => fetch(input, init), metadataProfile: "mcp-2026-07-28" }),
  ],
};

const tables = getAuthTables(options);
const sqlType = (type) => {
  if (type === "number" || type === "boolean") return "INTEGER";
  return "TEXT";
};

let sql = "-- Generated from Better Auth plugins: jwt, organization, mcp, cimd.\n";
sql += "-- Apply with: npx wrangler d1 migrations apply learn-mcp-step-04-auth --remote\n\n";

for (const [tableName, table] of Object.entries(tables)) {
  const columns = Object.entries(table.fields)
    .filter(([fieldName]) => fieldName !== "id")
    .map(([fieldName, field]) => {
      let line = `  "${fieldName}" ${sqlType(field.type)}`;
      if (field.required) line += " NOT NULL";
      if (field.unique) line += " UNIQUE";
      return line;
    });
  columns.unshift('  "id" TEXT PRIMARY KEY NOT NULL');
  sql += `CREATE TABLE IF NOT EXISTS "${tableName}" (\n${columns.join(",\n")}\n);\n\n`;
  if (table.indexes) {
    for (const [indexName, index] of Object.entries(table.indexes)) {
      const fields = (index.fields ?? []).map((field) => `"${typeof field === "string" ? field : field.name}"`).join(", ");
      if (fields) sql += `CREATE INDEX IF NOT EXISTS "${tableName}_${indexName}" ON "${tableName}" (${fields});\n`;
    }
    if (Object.keys(table.indexes).length > 0) sql += "\n";
  }
}

writeFileSync("migrations/0001_auth.sql", sql);
console.log(`Wrote migrations/0001_auth.sql with ${Object.keys(tables).length} tables.`);
