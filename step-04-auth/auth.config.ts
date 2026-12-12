import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { kyselyAdapter } from "@better-auth/kysely-adapter";
import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { DatabaseSync } from "node:sqlite";
import { Kysely, SqliteDialect } from "kysely";
import { fetchClientMetadataResource } from "./src/cimd-fetch.js";

/**
 * Config used only by `npx auth generate` to derive the D1 (SQLite) schema
 * from the same plugins the Worker uses. The runtime config is src/auth.ts.
 */
const sqlite = new DatabaseSync(":memory:");
const db = new Kysely({ dialect: new SqliteDialect({ database: sqlite }) });

export const auth = betterAuth({
  database: db,
  secret: "cli-only-secret-not-used-at-runtime-000000",
  baseURL: "https://learn-mcp-step-04.muskanmadni153.workers.dev",
  disabledPaths: ["/token"],
  plugins: [
    jwt({ disableSettingJwtHeader: true }),
    organization(),
    mcp({
      loginPage: "/sign-in",
      consentPage: "/consent",
      resource: "https://learn-mcp-step-04.muskanmadni153.workers.dev/mcp",
    }),
    cimd({ fetchClientMetadataResource, metadataProfile: "mcp-2026-07-28" }),
  ],
});
