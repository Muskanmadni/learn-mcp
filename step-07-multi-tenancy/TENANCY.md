# Tenancy decision record

## The three isolation models

| Model | Isolation | Cost | Migrations | Noisy neighbour | Backups | Compliance |
| --- | --- | --- | --- | --- | --- | --- |
| Shared tables + RLS (pool) | Policy on every row; one bug in a `WHERE` cannot cross companies while RLS is forced | Lowest: one database, one schema, one Hyperdrive config | Once per release | One tenant's load affects everyone; contain with per-company limits | One backup, restore affects all tenants | Usually fine for small business customers |
| Schema per tenant (bridge) | Each company has its own set of tables | Medium | Every migration runs once **per schema**; 800 tenants means 800 runs | Better separation inside one database | Per-schema restores are possible but fiddly | Better than shared, weaker than a separate database |
| Database / Neon project per tenant (silo) | Strongest: separate connection, keys and failure domain | Highest per tenant | Must run on every database; drift is the main risk | Fully isolated | Separate backup and restore | Meets "our data in its own database" clauses |

## Decision

Stockroom has many small distributors and one large retailer that requires its own database. We choose:

- **Shared tables with forced RLS for the default `shared` tier.** Every business row already carries `org_id`; `FORCE ROW LEVEL SECURITY` and a `FOR ALL TO PUBLIC` policy with `USING`/`WITH CHECK` on `current_setting('app.tenant_id', true)` make the database the second guard.
- **A dedicated Neon database for the `enterprise` tier.** The same numbered migrations are applied to it, and it gets its own least-privilege connector role and its own Hyperdrive config. The `tenants` control table says which binding a company uses.
- **No schema-per-tenant tier**: too many migrations for hundreds of small companies.

The choice lives in **one tenant router** (`src/db.ts:bindingFor`). Tools pass their `TenantContext`; no tool knows the tier and no tool accepts a company or user id.

## Where the company comes from

The user selects the company when connecting; the verified OAuth token speaks for one company for its whole life. `src/identity.ts` resolves `{ orgId, userId, role, tier, databaseBinding, requestId }` once per request. Membership and role are re-read from D1 on **every** request, so a removed member or demoted admin loses access on the next call even while their token is still valid. A user in two companies reconnects and picks the other one; there is no `switch_company` tool.

A personal company is created by a Better Auth `user.create` hook at sign-up, never lazily in a tool call — otherwise a removed member would silently receive a new company.

## Other places the company must travel

- `tenantKey(ctx, ...parts)` → `org:<orgId>:...` for KV settings (`SETTINGS`).
- `tenantObjectName(ctx, name)` → future Durable Object names.
- `TenantEnvelope` = `{ orgId, userId, requestId }` for future queue messages, Workflow params, tasks and events; handlers must re-check membership before consequential actions.
- Logs and errors contain counts and categories only, never rows.
- Invitations: an admin invites by email; the invitee accepts while signed in with that **exact verified email**. The server sends no email. Email-domain matching is deliberately not used as proof of company membership.
- Closing a company must stop sign-ins, delete its rows in every store it used (Neon, KV keys, any dedicated database) and record that in an audit log.

## Test results

`npm test` runs the cross-tenant suite in `test/tenancy/` plus `scripts/query-check.mjs` and `scripts/check-tools.mjs`:

- 6/6 Vitest tests passed: helper scoping; a shared company and a dedicated company each reach **their own** database and see rows; an unregistered company sees zero; a guessed order id from the dedicated company is invisible in the shared company; a query with no `WHERE org_id` still fails closed under RLS; KV settings keys differ per company; a demoted admin's next call shows `member`, and a removed member's next call throws `No company membership`.
- `query-check`: 19/19 business SQL strings mention `org_id`.
- `check-tools`: no tool input schema accepts `org_id`, `orgId` or `userId`.
- The suite has recorded a planted bug: a query outside `forTenant` would see nothing for the connector role (no company set), so a cross-company read fails.
