Live MCP URL: https://learn-mcp-step-07.muskanmadni153.workers.dev/mcp

# Step 07 Notes: Multi-Tenant MCP Servers and Databases

## What I Built

- **Worker:** `learn-mcp-step-07` with its own D1 auth DB (`learn-mcp-step-07-auth`, id `dadd918e-2b26-417d-ba58-e9a01435ebac`), its own KV namespace for settings (`learn-mcp-step-07-settings`, id `d02c4a5bbec24cf2ab19be893a644dab`) and Neon branches `step-07` (production) and `step-07-dev` from step 06.
- **Dedicated tier:** a separate Neon project `learn-mcp-step-07-enterprise` (id `withered-king-46796736`) with the same numbered migrations and its own least-privilege connector role and Hyperdrive config. Both Hyperdrive configs have query caching off.
- **`TENANCY.md`**: the comparison of pool / bridge / silo, the decision (shared + RLS for most, dedicated database for enterprise), where the company comes from, and the test results.
- **One tenant context per request:** `src/identity.ts` resolves `{ orgId, userId, role, tier, databaseBinding, requestId }` from the verified token, re-checking D1 membership and role every call. Removal or demotion takes effect on the next call. A personal company is created at sign-up; a removed member is refused, not given a new company.
- **Tenant router:** `src/db.ts` picks the Hyperdrive config from the context; tools pass only `TenantContext`. No tool knows the tier. Every business query runs in `forTenant` with `set_config('app.tenant_id', $1, true)` inside one transaction.
- **Helpers:** `tenantKey()` (KV), `tenantObjectName()` (future Durable Objects), `TenantEnvelope` (`orgId`, `userId`, `requestId`) for future queues/Workflows/tasks/events, with unit tests.
- **Company tools:** `list_my_companies` (company name, role and tenant tier; tells the user to reconnect to switch), `get_company_settings` and admin-only `update_company_settings` (Neon + KV cache under `org:<orgId>:settings`, cleared on update), admin-only `invite_member` and `remove_member` (scoped to the caller's company by email, never by id). `invite_member` returns an accept URL on `/accept-invitation`; the invitee accepts while signed in with that exact email.
- **No tool accepts a company or user id** — enforced by `scripts/check-tools.mjs`.

## Commands

Run inside `step-07-multi-tenancy/`:

```bash
npm install
npm run typecheck
npm test                      # cross-tenant suite + query check + tool-input check
npm run db:migrate            # apply migrations to DATABASE_URL (run once per tenant database)
npm run dev
npm run deploy
```

Local Hyperdrive connection strings live in the git-ignored `.dev.vars` (one for the shared dev branch, one for the enterprise dev database); the production configs in `wrangler.jsonc` hold only ids. No connection string or secret is committed.

## Verification

- `npm run typecheck`: passed, 0 errors.
- `npm test`: 6/6 cross-tenant tests passed; `query-check` 19 business SQL strings all mention `org_id`; `check-tools` found no tool input taking a company or user id.
- Migrations applied to `step-07-dev`, `step-07` and the enterprise project, including `0006_tenants_and_settings.sql`.
- Deploy output shows `AUTH_DB`, `SETTINGS`, `HYPERDRIVE` and `HYPERDRIVE_ENTERPRISE` bindings.

## Prompts to try in Claude and ChatGPT (as two different companies)

1. "Which companies do I belong to?" → `list_my_companies` (reconnect to switch; no switch tool).
2. "Show my company's settings." → `get_company_settings`.
3. "Change our currency to PKR and fiscal year start to 7." → member refused with a 403-style error; admin succeeds.
4. "Page through my orders." → only your company's rows.
5. "Show me the order ORD-XXXX from the other company." → not found, never another company's row.
6. "Invite ali@example.com as a member." → admin only; invitee accepts while signed in with that exact email.

To confirm which database a company reached, use `wrangler tail` and the Hyperdrive binding name in the deployment/trace; the two configs have different ids and origins.

## Screenshots

- `claude.png` / `claude_owner_test1_list_companies.png` — two companies with roles and tenant tiers.
- `claude_owner_test2_Company_setting.png` — settings read for the connected company.
- `claude_owner_test3_update Setting.png` — owner updating company settings (allowed).
- `claude_Owner_test_4_SwitchCompanyContext.png` — reconnecting to work in the other company.
- `claude_member_test2.png` — the member's two companies, roles/tiers and settings read.
- `claude_member_test04.png` — the member's 403-style refusal on update.
- `claude_member_test05.png` / `claude_member_test06.png` — cross-company order access and `org_id` argument refused.
- `claude_member_test07.png` / `claude_member_test08.png` — reconnect explanation and membership-removal check.

## Reflection

_What I learned · what was hard and how I got past it · what I will learn next on my own._

## Status

Step 07 complete.
