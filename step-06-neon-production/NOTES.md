Live MCP URL: https://learn-mcp-step-06.muskanmadni153.workers.dev/mcp

# Step 06 Notes: Production Data Tools on Neon

## What I Built

- **Worker:** `learn-mcp-step-06`, deployed with its own D1 auth DB (`learn-mcp-step-06-auth`, id `eac6c519-94b0-4b21-8b8b-cc85e7eb02ec`) and its own Neon branches: production `step-06` and dev `step-06-dev`, both branched from step 05's branch.
- **Hyperdrive:** config `learn-mcp-step-06-connector` (id `0cfd0fa16a7c48d3b04edd32963ea0b5`) in front of the production branch, bound as `HYPERDRIVE`, connecting as the least-privilege role `stockroom_connector`. `wrangler hyperdrive get` confirms `"caching": {"disabled": true}` — a cache keyed by query text would not know the company in the transaction and could hand one company's result to another.
- **Two roles:** `neondb_owner` runs migrations and seed scripts (it has BYPASSRLS); `stockroom_connector` is created **in the migration** (`0004_rls.sql`) with `NOBYPASSRLS`, has only SELECT/INSERT/UPDATE/DELETE on the business tables, no DDL and no `TRUNCATE`. Verified in a test: `rolbypassrls = false`.
- **Connection handling:** `src/db.ts` opens a short-lived `pg` Client per query using `env.HYPERDRIVE.connectionString`, attaches an `error` listener, and routes every business query through `forTenant(env, orgId, fn)`: `BEGIN` → `set_config('app.tenant_id', $1, true)` → tool queries → `COMMIT`, rollback on error. The setting is transaction-scoped, so a pooled connection never carries the previous caller's company.
- **Row-level security:** `ENABLE` + `FORCE ROW LEVEL SECURITY` and a `FOR ALL TO PUBLIC` policy on `customers`, `categories`, `products`, `orders`, `order_items` and `staging.flat_sales`, with `USING (org_id = current_setting('app.tenant_id', true))` and the same `WITH CHECK`. With no company set the comparison is never true, so the query sees nothing and writes are refused (fails closed).
- **Closing the gaps from lesson 19.10:** identical "No such customer or product in your company" error for a missing or foreign row; no `SECURITY DEFINER` functions; no views or materialized views; neither role has `TRUNCATE`; Hyperdrive caching off; only counts and summaries in logs and errors, never rows.
- **Tools:** `describe_schema`, `answer_business_question`, `compare_designs` from step 05 (now tenant-scoped through `forTenant`), plus:
  - `list_orders` — filters by date range, customer and product, keyset cursor pagination (`limit` 1–50), short rows and a `nextCursor`.
  - `get_sales_summary` — small totals grouped by month, product or customer.
  - `create_order` — strict Zod validation, checks the customer and every product inside the transaction, copies `products.list_price` into each line's `unit_price`, inserts the header and all lines atomically, and returns a recoverable error if anything is missing.

## Planted bugs and which check catches them

Ran `npm run test:bugs` against the dev branch (results recorded here):

| Bug | What it did | Result | Caught by |
| --- | --- | --- | --- |
| 1. Policy `WITH CHECK (true)` | Inserted a row for `org-B` while the transaction was `org-A` | Insert succeeded; after restoring the tenant-checking `WITH CHECK`, the same insert was refused | Data matrix |
| 2. Query outside `forTenant` | Read `orders` as `stockroom_connector` with no company set | 0 rows — fails closed | Data matrix |
| 3. Query with no `org_id` filter | Read `orders` as the connector with `app.tenant_id = demo-org`, query text had no `WHERE org_id` | RLS still returned only the 20 demo rows | **Not** the data matrix — `node scripts/query-check.mjs` fails any business SQL string without `org_id` (19 strings checked) |

`npm test` runs the Vitest suite and the query check together, so bug 3 is covered in CI too.

## Commands

Run inside `step-06-neon-production/`:

```bash
npm install
npm run typecheck
npm test                       # 5 Worker tests + static query check
npm run test:bugs              # the three planted-bug demonstrations
npm run db:migrate             # apply db/migrations/*.sql once, in order
npm run dev                    # local Hyperdrive uses the local connection string in .dev.vars
npm run deploy
```

Recreating resources elsewhere: create `step-06` and `step-06-dev` Neon branches, apply the migrations to each, create the connector role in the migration, set its login password with `node scripts/set-connector-password.mjs` (password only in env), then create a Hyperdrive config with `--caching-disabled`. Locally, `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` comes from the git-ignored `.dev.vars`; for tests it points at a NOBYPASSRLS test role so RLS is actually exercised. No connection string is committed.

## Verification

- `npm run typecheck`: passed, 0 errors.
- `npm test`: 6/6 passed — 401 challenge; connector role has no BYPASSRLS; `forTenant` sets the company and a query outside it sees null; data matrix finds the demo company's rows in all six tables and zero rows for a stranger in all six; a fresh company is auto-seeded through RLS without changing the demo data; a failed order line rolls back the whole transaction.
- Fix recorded: the first auto-seed returned zero orders because the connector could not read `demo-org` rows while its tenant was the new company. `src/seed.ts` now reads demo rows in a `demo-org` transaction and writes copies in the new company's transaction; `0005_sequence_grants.sql` grants sequence usage for the BIGSERIAL flat table.
- `npm run test:bugs`: all three demonstrations produced the expected results above.
- `node scripts/query-check.mjs`: 19 business SQL strings all mention `org_id`.
- Migrations applied to `step-06-dev` first, then `step-06`.
- Live: `/sign-in` and protected-resource metadata → 200; unauthenticated `POST /mcp` → 401. Deploy output shows the Hyperdrive binding; `wrangler hyperdrive get` shows user `stockroom_connector` and caching disabled.

## Prompts to try in Claude and ChatGPT

1. "Page through my orders, 10 at a time."
2. "Show only orders from Karachi Foods in March."
3. "Give me revenue by month."
4. "Record a new order for Karachi Foods with two Widget A lines."
5. "Can you see any other company's orders?" (should be none)

Confirm requests go through Hyperdrive with `wrangler tail`: the Worker uses `env.HYPERDRIVE`, not a raw Neon URL.

## Screenshots

- `claude.png` / `claude_create_order.png` — creating an order in Claude (name-based input, atomic write).
- `claude_list_orders.png` — paging through orders with rows and `nextCursor`.
- `claude_recent_order_step06.png` — the newly created order visible in the list.
- `claude_mcp_step06.png` — the step 06 MCP connector and its tools in Claude.

## Reflection

_What I learned · what was hard and how I got past it · what I will learn next on my own._

## Status

Step 06 complete.
