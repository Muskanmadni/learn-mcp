# Step 16: Threat Model — Stockroom MCP Server

## Assets

- Business records in Neon: customers, products, orders, order items, playbooks, imports, reports, event outbox, audit log.
- Auth data in D1: users, sessions, OAuth clients, consents, signing keys (`jwks`).
- Per-user state in `UserState` Durable Objects: draft orders, write rate limit, event subscriptions, seen-event IDs.
- Per-company fan-out index in `CompanyEvents`, queued import/event messages, Workflow instances and tasks.
- Secrets: `BETTER_AUTH_SECRET`, `REQUEST_STATE_KEY`, Hyperdrive connection strings, webhook HMAC secrets.

## Attackers and entry points

- **Signed-in user of another company** guessing IDs (`run_id`, `report_id`, `taskId`, `orderId`, `subscriptionId`) or replaying a confirmation.
- **Removed or demoted member** with a still-valid token, or whose background job was queued before removal.
- **Outsider who can write text** into a CSV import (customer/product name), a company playbook, an event payload or a display name — prompt injection and XSS.
- **Holder of a token for a different audience** (billing service, another MCP server) replayed against `/mcp`.
- **Abusive caller** sending oversized input, flooding writes, or registering an internal webhook URL for SSRF.
- **Accidental leak** of secrets through code, logs, tool results or `requestState`.

## Threat model: ranked risks, fixes and proof

| # | Risk | Fix | Test that proves it |
|---|---|---|---|
| 1 | Cross-tenant data or event leak via guessed IDs | Verified token → `resolveTenant` on every request; no tool takes company/user IDs; forced RLS on every Neon table (`set_config('app.tenant_id', …)` per transaction); tenant object names `org:<orgId>:…`; ownership checks on tasks, reports, events and subscriptions | `test/tenancy.test.ts`, `test/tasks.test.ts`, `test/events.test.ts`, `test/queues.test.ts`, `test/workflow.test.ts` |
| 2 | Token audience, issuer or expiry wrong (token meant for another server accepted) | `requireMcpAuth` verifies issuer, audience (`.../mcp`), expiry and JWKS; `assertTokenForThisServer` is an independent second guard on the same claims; tokens are never forwarded to Neon, webhooks or any downstream service (server credentials only) | `test/security.test.ts` > "token audience, issuer and expiry"; `scripts/check-security.mjs` |
| 3 | Sealed requestState: destructive action run without real user approval, or approval replayed across company/user/arguments | `cancel_report`, `remove_member`, `clear_draft`, `unsubscribe_from_events` return `input_required` with a form-mode elicitation asking for the word `CONFIRM`, or a two-call sealed `confirmationToken` when the client lacks elicitation. `createRequestStateCodec` seals with HMAC-SHA256, constant-time check and 120s expiry; our `bind` puts `{orgId, userId, 'tools/call'}` in the codec tag and a second HMAC fingerprint binds `{orgId, userId, tool, argsHash}` | `test/security.test.ts` > "sealed confirmation state" (matching, changed args, other user, other company, tampered, expired, wrong word) |
| 4 | Prompt injection in imported customer/product names, notes, playbooks or event data | Strict Zod schemas on every tool; `maxToolInputElements: 200`; outsider-written text is labelled with `UNTRUSTED_DATA_NOTICE` and `_meta["io.modelcontextprotocol/untrustedData"]`; HTML escaped in `escapeUntrustedText`; React widgets escape text; no tool or handler ever interprets data text as instructions | `test/security.test.ts` > "input validation and untrusted output", `test/queues.test.ts` (bad CSV rows rejected) |
| 5 | Stale authority in background work | Queue consumers, Workflow publish step, `tasks/update` and webhook delivery re-check D1 membership and role right before each consequential action; scheduled cleanup uses the coordinator's own least-privilege state, never a borrowed user token or an owner DB role | `test/queues.test.ts` (demoted admin mid-import), `test/tasks.test.ts` (removed starter while waiting), `test/events.test.ts` (removed subscriber receives nothing) |
| 6 | Over-powered tools / missing scopes | SDK v2 `requireScopes('mcp:read')` on read-only tools and `requireScopes('mcp:tools')` on writes, checked on every call; D1 role checks for admin-only tools; least-privilege `stockroom_connector` (no `BYPASSRLS`) | `scripts/check-tools.mjs`, `scripts/check-security.mjs`, `test/tenancy.test.ts` |
| 7 | SSRF through event webhooks | `isSafeWebhookUrl` requires `https`, rejects localhost/private/link-local IPs and `.local`/`.internal`, checked at subscribe **and** delivery; `redirect: "manual"` (never follows redirects); deliveries signed with Standard Webhooks HMAC | `test/events.test.ts` > "refuses private or http webhook URLs" |
| 8 | Secrets in code, logs or tool results | Secrets only via `wrangler secret put` and git-ignored `.dev.vars`; `.dev.vars.example` carries placeholders; audit log stores only company, user, tool, outcome and duration — no arguments, tokens or personal data; static secret scan over step files | `scripts/check-security.mjs`, `test/security.test.ts` > "audit log" |
| 9 | Abuse / unbounded input and write floods | Zod min/max on all strings, arrays and numbers, `maxToolInputElements: 200`; `UserState` Durable Object enforces an exact per-user limit of 20 write calls per `RATE_LIMIT_WINDOW_MS` | `test/durable-objects.test.ts` (25 simultaneous calls → 20 allowed, 5 denied), `test/security.test.ts` |
| 10 | Unaudited actions | Every registered tool is wrapped once by `installToolGuards`, writing to the RLS-protected `audit_log` table in the same company scope | `test/security.test.ts` > "audit log" |

## Tests

Run `npm test` inside `step-18-security-hardening/`: 42 Vitest tests across 9 files plus 8 static checks (`query-check`, `check-tools`, `check-widgets`, `check-workflow`, `check-tasks`, `check-events`, `check-security`). `test/security.test.ts` proves token audience/issuer/expiry refusal, sealed confirmation (matching, changed arguments, other user, other company, tampered, expired, wrong word), strict input limits, untrusted output marking and the secret-free audit log.

## Secret rotation

- `BETTER_AUTH_SECRET`: shared with the reused D1 auth DB; rotating it requires re-encrypting/regenerating the `jwks` row and invalidating all sessions, so rotate all steps that share the D1 database together.
- `REQUEST_STATE_KEY`: generate 32+ random bytes, `wrangler secret put REQUEST_STATE_KEY` on each step, update `.dev.vars`; in-flight confirmations expire immediately (max 120s).
- `DATABASE_URL` (owner migration URI) and Hyperdrive local strings: only in git-ignored `.dev.vars` / Wrangler secrets; rotate the Neon password and update secrets together.
- A committed secret is compromised immediately: rotate it first, then clean history if required.
