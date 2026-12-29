Live MCP URL: https://learn-mcp-step-15.muskanmadni153.workers.dev/mcp

# Step 15 Notes: Events

## What I Built

- **Worker:** `learn-mcp-step-15` — step 14 code plus the MCP Events extension (`io.modelcontextprotocol/events`).
- **Account limits:** the account is at its free-plan limits (10 D1 databases, 10 Hyperdrive configs, Neon shared-branch limit), so this step reuses step 13's D1 auth DB (`learn-mcp-step-15-auth`, id `274c7b88-9bdf-44b5-9fc9-4221e9c7a31b`) **with the same `BETTER_AUTH_SECRET`** (required to decrypt the shared `jwks` key), the same Hyperdrive configs and Neon branches. It has its own settings KV (`7d4b370dff31400db24fdd83a22ab895`), queues (`learn-mcp-step-15-events`, `-dlq`, `learn-mcp-step-15-order-imports`, `-dlq`) and account-unique Workflow name `SALES_REPORT_STEP_15`, so steps 13 and 14 keep working. Migration `0012_events.sql` adds one RLS-protected `event_outbox` table.
- **Two event types (`src/events-schema.ts`):**
  - `order.created` → `{ orderId, total, customerName }` (IDs and totals, never full customer records, phone, address or payment notes).
  - `sales.threshold_reached` → `{ month, total, threshold }`, emitted once per company per month when monthly sales cross the company's `sales_threshold` in `company_settings` (default `10000.00`, the exact value shown by `get_company_settings`; `set_sales_threshold` updates that same row and clears the settings cache, so there is one source of truth).
- **Transactional outbox (`src/event-outbox.ts`, `src/order-write.ts`, `src/production.ts`):** `writeOrderEvents` runs inside `insertOrder`'s `forTenant` transaction, so a rolled-back order never leaves an event behind. After commit, `publishOutbox` claims undelivered rows and sends them through `EVENT_DELIVERY` (Zod-validated, carrying the step 7 tenant envelope), so a slow webhook never blocks `create_order` and a failed send after commit never loses an event. Row IDs are stable UUIDs (`eventId`), and the cursor is the outbox's monotonic `seq`, so clients can deduplicate and resume.
- **Subscriptions and state (trade-off):** subscriptions, poll cursors, the last threshold month and a bounded 200-ID seen-event set live in each user's `UserState` Durable Object named `org:<orgId>:user:<userId>` (step 11 pattern: strongly consistent and naturally scoped to the verified user). Because `sales.threshold_reached` is company-wide, a **second** Durable Object per company (`CompanyEvents`, `org:<orgId>:events`) only indexes the subscribed user IDs for fan-out; the authoritative subscriptions stay per user. The alternative — one company DO holding every member's subscriptions — makes fan-out simpler but mixes all members' data in one object and still needs per-user checks. The outbox also enforces one `sales.threshold_reached` per company per month.
- **Queue fan-out (`src/event-delivery.ts`):** the consumer re-checks each subscriber's current membership in D1 right before delivering, drops removed members from the index, verifies the webhook URL again (`https` only, public host, no private/loopback/link-local IP, redirects not followed), signs POSTs with Standard Webhooks HMAC (`webhook-id`, `webhook-timestamp`, `webhook-signature`) and deduplicates by `eventId`. Transient failures retry and then go to the DLQ.
- **Events wire protocol (`src/events-protocol.ts`):** `server/discover` advertises `io.modelcontextprotocol/events: { listChanged: true }` (plus `io.modelcontextprotocol/tasks`), and `events/list`, `events/poll` (cursor + `nextPollMs`), `events/subscribe` (poll or webhook with 24h TTL), `events/unsubscribe` are served directly over HTTP. Every call uses the tenant resolved from the verified token.
- **Fallback tools (`src/events.ts`):** `list_recent_events`, `subscribe_to_events`, `unsubscribe_from_events`, `list_event_subscriptions`, `set_sales_threshold` (admin/owner only) work in clients without Events support.

## Commands

Run inside `step-15-events/`:

```bash
npm install
npm run typecheck
npm test                      # 36 tests + query, tool, widget, workflow, task and event checks
npm run build:widgets         # four self-contained ui:// bundles
npm run deploy                # deploys the Worker with SALES_REPORT_STEP_15 and both queue consumers
node scripts/migrate.mjs      # applies db/migrations/*.sql to DATABASE_URL (owner connection)
```

## Verification

- `npm run typecheck`: passed, 0 errors.
- `npm test`: 36/36 passed across 8 files, including 7 `test/events.test.ts` tests: discover/list of both event types, transactional outbox with once-per-month threshold and rollback check, cross-company isolation in `recentEvents`/`pollEvents`/`events/poll`, webhook duplicate delivery ignored + removed member receives nothing, `company_settings.sales_threshold` as the single threshold source, SSRF URL refusal, and idempotent outbox publish. Plus 6 static checks (`query-check`, `check-tools`, `check-widgets`, `check-workflow`, `check-tasks`, `check-events`).
- `npm run deploy`: published `learn-mcp-step-15` with `workflow: SALES_REPORT_STEP_15`, `USER_STATE`, `COMPANY_EVENTS`, `AUTH_DB`, `SETTINGS`, both Hyperdrive configs, `AI`, `EVENT_DELIVERY` and both queue consumers.
- Live: `/sign-in` 200, unauthenticated `POST /mcp` 401. Full OAuth flow verified (Allow → token 200 → `tools/list` 200 with 33 tools → `server/discover` 200 advertising `io.modelcontextprotocol/skills`, `io.modelcontextprotocol/events` and `io.modelcontextprotocol/tasks`).

## Client support (client matrix)

The [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix) lists no Events support in Claude yet and webhook-only support in ChatGPT. Both clients work through the fallback tools (`list_recent_events`, `subscribe_to_events`, `set_sales_threshold`); a client declaring `io.modelcontextprotocol/events` can use `events/list`, `events/poll` and `events/subscribe` instead.

## Event → task / widget example flow

1. `create_order` commits an order and writes `order.created` + (if the month's total crossed the threshold) `sales.threshold_reached` to the outbox in the same transaction; `publishOutbox` hands them to the queue.
2. A subscribed agent receives `sales.threshold_reached` (`{ month, total, threshold }`) — small, actionable data with no instructions inside the payload (treat event text as untrusted data).
3. The model calls `generate_sales_report` (step 14 Task backed by the Workflow) and shows the `TaskStatus` widget (`ui://widgets/task-status.html`) for progress and finished monthly totals.
4. For `order.created` (`{ orderId, total, customerName }`), the model calls `get_sales_summary` or `list_orders` with its `orders-table` widget to fetch fresh authoritative data. Follow-up tool calls still go through normal MCP authorization — receiving an event never authorizes an action.

## Prompts to try in Claude and ChatGPT

1. "Show my recent company events." → `list_recent_events` returns `order.created` and `sales.threshold_reached` occurrences with `eventId`, `name`, `timestamp` and small `data`.
2. "Subscribe me to order.created events." → `subscribe_to_events` returns a `subscriptionId` (poll mode by default).
3. "Create order for <customer> with <product> x2." → `create_order` succeeds quickly; a new `order.created` event appears in `list_recent_events` / `events/poll`, and `sales.threshold_reached` appears once when the month crosses the threshold.
4. "Set the monthly sales threshold to 500.00." → admin/owner only, then the next qualifying order emits `sales.threshold_reached`.
5. "List my event subscriptions" / "Unsubscribe <subscriptionId>" → scoped to the signed-in user only.

## Screenshots

Claude (claude.ai) test run of the step 15 connector:

- `claude.png` — read-only `list_recent_events` returning three company events: `sales.threshold_reached` (`evt-f94c77dc…`, 1,050.00 vs 1,000.00), `order.created` (`evt-9ee524c3…`, `ORD-B1CC4BA3`, 400.00) and `order.created` (`evt-fdfd068d…`, `ORD-E820B438`, 200.00).
- `claude_mcp_step15.png` — step 15 connector in Claude.

![Step 15 recent events in Claude](claude.png)

`chatgpt.png`: pending (ChatGPT test / client-support note still to be added).

## Status

Step 15 complete.
