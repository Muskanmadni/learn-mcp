Live MCP URL: https://learn-mcp-step-12.muskanmadni153.workers.dev/mcp

# Step 12 Notes: Background Work with Queues

## What I Built

- **Worker:** `learn-mcp-step-12`, deployed from `step-12-queues/` with its own D1 sign-in database (`learn-mcp-step-12-auth`, id `1aaa6943-db55-49f2-9386-3635dc5e8af0`, with `db/auth/0001_auth.sql` applied) and its own settings KV namespace (`learn-mcp-step-12-settings`, id `26e4c4c53a1a43c3a37b7393f758c769`). A fresh `BETTER_AUTH_SECRET` was generated in the git-ignored `.dev.vars`.
- **Queues:** `learn-mcp-step-12-order-imports` (producer + consumer, `max_batch_size: 10`, `max_batch_timeout: 5`, `max_retries: 3`, `retry_delay: 10`, dead-letter queue `learn-mcp-step-12-order-imports-dlq`) and a consumer on the DLQ (`max_batch_size: 10`, `max_batch_timeout: 5`, `max_retries: 2`). The step number in both names keeps later steps from taking this step's messages, because a queue has one consumer.
- **Account limits (same as step 11):** the account has reached its 10-Hyperdrive limit and the Neon shared project its branch limit, so this step reuses the step 11 Hyperdrive configs (`learn-mcp-step-11-shared` and `learn-mcp-step-10-enterprise`) and the same two Neon branches. The new `0010_imports.sql` migration is additive (three new RLS-protected tables and grants), so step 11 keeps working. `compatibility_date` is `2026-12-22`, the newest date supported by the installed local `workerd` binary; a newer date is rejected by local Vitest.
- **Neon schema (`db/migrations/0010_imports.sql`):**
  - `imports`: one row per import (`import_id`, `started_by`, `status`, `total_rows`, `rows_done`, `rows_failed`, `batches_total`, `batches_done`, `reason`), with forced RLS on `org_id`.
  - `import_batches`: one row per queued message, so a retry or dead-letter move is counted once.
  - `import_rows`: primary key `(org_id, import_id, row_no)` — the idempotency key for each CSV data row — with `status`, `order_id` and `error`; forced RLS on every table, grants to `stockroom_connector` and `stockroom_test` (no `TRUNCATE`, no DDL).
- **`bulk_import_orders` tool:** owner/admin only (role from the verified request), rate-limited by the step 11 Durable Object, validates CSV size (100,000 chars / 1,000 rows) and header (`order_id,customer_email,order_date,product_name,quantity,unit_price`), records the import in Neon, splits rows into messages of 50 with the step 7 tenant envelope (`orgId`, `userId`, `requestId`), sends them with `sendBatch` and returns `importId` right away. Annotations: `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`, `openWorldHint: false`.
- **`queue()` consumer in the same Worker:** validates each message, resolves the tier only from the control-plane `tenants` table, checks the import belongs to the company and the message's user is the starter, re-checks current D1 membership **and** role right before writing (removal or demotion marks the import `refused` with a reason and writes nothing more), validates each row, resolves customer email and product name inside the tenant's database, inserts into `orders` and `order_items` with `ON CONFLICT ... DO NOTHING` keyed by `(org_id, ...)` and `line_no = row_no`, and records every bad row's CSV line and reason in `import_rows`. All writes go through the step 7 tenant router (`forTenant`), so RLS is forced on every transaction.
- **Ack vs retry:** permanent problems (malformed message, foreign/unknown import, insufficient role, bad row values) are recorded and acked; transient database errors call `message.retry()`, so Cloudflare retries the message and moves it to the DLQ after 3 retries. The DLQ consumer marks those rows failed with *"Message exhausted queue retries and was moved to the dead-letter queue."* and marks the batch done, so an import always finishes instead of waiting forever.
- **`get_import_status` tool:** returns rows done, rows failed (up to 10 reasons with CSV line numbers, plus a truncation count), batches done/total, `finished`, and any refusal reason, for imports started by the signed-in user in their company only.

## Commands

Run from inside `step-12-queues/`:

```bash
npm install
npm run typecheck
npm test                      # 21 tests, including duplicate delivery, mid-import removal and demotion, DLQ and cross-tenant
npm run deploy                # builds widgets and deploys the Worker with both queue consumers
node scripts/migrate.mjs      # applies db/migrations/*.sql to the DATABASE_URL branch (owner connection)
```

Cloudflare resources created for this step:

```bash
npx wrangler d1 create learn-mcp-step-12-auth
npx wrangler d1 migrations apply learn-mcp-step-12-auth --remote   # needs "migrations_dir": "db/auth" on the D1 binding
npx wrangler kv namespace create learn-mcp-step-12-settings
npx wrangler queues create learn-mcp-step-12-order-imports
npx wrangler queues create learn-mcp-step-12-order-imports-dlq
```

## Verification

- `npm run typecheck`: passed, 0 errors.
- `npm test`: 21/21 tests pass across 5 files (including 8 new `test/queues.test.ts` tests: CSV parsing, idempotent redelivery, failed-row reasons, removal and demotion mid-import, cross-tenant isolation, DLQ completion, malformed-message ack), plus `query-check` (18 SQL strings), `check-tools` and `check-widgets`.
- `npm run deploy`: published `learn-mcp-step-12` with `ORDER_IMPORTS`, `AUTH_DB`, `SETTINGS`, both Hyperdrive configs, `AI` and `USER_STATE` bindings, and both queue consumers.

## Sample CSV (with deliberately bad rows)

Header: `order_id,customer_email,order_date,product_name,quantity,unit_price`

```csv
order_id,customer_email,order_date,product_name,quantity,unit_price
ORD-IMP-0001,ali@karachifoods.example,2026-03-08,Widget A,2,100.00
ORD-IMP-0002,hina@islamabadmart.example,2026-03-09,Widget B,1,150.00
ORD-IMP-0003,ali@karachifoods.example,2026-02-31,Widget A,1,100.00
ORD-IMP-0004,nobody@missing.example,2026-03-08,Widget A,1,100.00
ORD-IMP-0005,omar@quetta.example,2026-03-10,Widget C,0,200.00
```

Row 3 has an impossible date, row 4 has an unknown customer email and row 5 has quantity 0 — all three should be reported by `get_import_status` with reasons, while rows 1 and 2 create orders.

## Prompts to try in Claude and ChatGPT

1. "Import this CSV as a background bulk order import: <paste the CSV above>" → `bulk_import_orders`, returns `IMP-...`.
2. "Check the status of import IMP-DF79B232 and tell me which rows failed and why." → `get_import_status`; repeat until `finished` is true (replace the ID with your own import ID for later runs).
3. "Fix the bad rows and import the corrected CSV." → a second `bulk_import_orders`.

To see the queues in the Cloudflare dashboard: **Queues → learn-mcp-step-12-order-imports** (messages, retries, consumer settings) and **Queues → learn-mcp-step-12-order-imports-dlq** (messages that exhausted retries). **Workers & Pages → learn-mcp-step-12 → Logs** shows the consumer's ack/retry log lines.

## Looking ahead: file uploads

In this step the CSV travels as text in the tool argument, so it passes through the model's context and must stay under 100,000 characters. Once MCP's [File Uploads extension](https://github.com/modelcontextprotocol/experimental-ext-file-uploads) is supported by clients, `bulk_import_orders` would stop taking `csvText`: the server would return a pre-signed upload URL for an R2 object keyed `org:<orgId>:imports:<importId>.csv`, the client would PUT the file directly to R2, and the tool would enqueue only a small message pointing at that object. The bytes would never enter the model's context, and the consumer would stream and parse the object with the same `(org_id, import_id, row_no)` idempotency key.

## Screenshots

- `claude-test-1.png` — `bulk_import_orders` starting `IMP-DF79B232` and reporting 2 imported / 3 failed.
- `claude.png` / `claude-test-2.png` — `get_import_status` for `IMP-DF79B232` with CSV lines 4, 5 and 6 and their failure reasons.
- `claude-mcp-step-12.png` — the step 12 MCP connector in Claude.

## Status

Step 12 complete.
