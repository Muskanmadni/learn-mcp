Live MCP URL: https://learn-mcp-step-16.muskanmadni153.workers.dev/mcp

# Step 16 Notes: Security Hardening for MCP Servers

## What I Built

- **Worker:** `learn-mcp-step-16` — step 15 code plus `SECURITY.md` (full threat model), token guards, sealed elicitation confirmations, per-tool scopes, untrusted-output marking, a structured audit log and static secret hygiene checks.
- **Account limits:** reuses step 13's D1 auth DB with the same `BETTER_AUTH_SECRET` (required for the shared `jwks` key), the same Hyperdrive configs and Neon branches, with its own settings KV (`618cea8720c0414394d95bddd18ba0a2`), queues (`learn-mcp-step-16-events`, `-dlq`, `learn-mcp-step-16-order-imports`, `-dlq`) and account-unique Workflow `SALES_REPORT_STEP_16`. Migration `0013_audit.sql` adds an RLS-protected `audit_log` table.
- **Token guards (`src/security.ts`):** `requireMcpAuth` verifies issuer, audience (`.../mcp`), expiry and JWKS; `assertTokenForThisServer` is an independent second guard on every `/mcp` request. No user token is passed to Neon, webhooks or any downstream service.
- **Per-tool scopes and least privilege:** `installToolGuards` adds SDK v2 `requireScopes("mcp:read")` to read-only tools and `requireScopes("mcp:tools")` to writes on every call; D1 role checks still govern admin-only actions. `stockroom_connector` has no `BYPASSRLS`.
- **Sealed confirmations (`src/confirmation.ts`):** `cancel_report`, `remove_member`, `clear_draft` and `unsubscribe_from_events` ask the user to type `CONFIRM` via form-mode elicitation (`input_required`), or a two-call `confirmationToken` for clients without elicitation. `createRequestStateCodec` (HMAC-SHA256, constant-time verify, 120s expiry) is wired into `ServerOptions.requestState.verify`; our `bind` puts `{orgId, userId, "tools/call"}` into the codec's HMAC bind tag, and a second HMAC `fingerprint` binds `{orgId, userId, tool, argsHash}`. Missing, changed, expired, tampered, cross-user or cross-company state is refused.
- **Input and output handling:** strict Zod schemas on every tool, `maxToolInputElements: 200`, `escapeUntrustedText` and `UNTRUSTED_DATA_NOTICE` + `_meta["io.modelcontextprotocol/untrustedData"]` on tools returning outsider-written text. React widgets escape text; no handler interprets data text as instructions.
- **Secrets, limits and audit (`0013_audit.sql`, `scripts/check-security.mjs`):** `REQUEST_STATE_KEY` is a Wrangler secret (32+ random bytes), rotation steps are in `SECURITY.md`; `UserState` enforces 20 write calls per `RATE_LIMIT_WINDOW_MS`; `installToolGuards` writes one audit row per tool call (company, user, tool, outcome, duration — never arguments, tokens or PII).

## Commands

Run inside `step-16-security-hardening/`:

```bash
npm install
npm run typecheck
npm test                      # 42 tests + 8 static checks incl. check-security
npm run build:widgets         # four self-contained ui:// bundles
npm run deploy                # deploys the Worker with SALES_REPORT_STEP_16 and both queue consumers
node scripts/migrate.mjs      # applies db/migrations/*.sql to DATABASE_URL (owner connection)
```

## Verification

- `npm run typecheck`: passed, 0 errors.
- `npm test`: 42/42 passed across 9 files, including 6 new `test/security.test.ts` tests (wrong audience/issuer/expiry refused; sealed confirmation matching, changed arguments, another user, another company, tampered token, expiry and wrong confirmation word; oversized input rejected; untrusted text marked/escaped; secret-free audit log), plus 8 static checks (`query-check`, `check-tools`, `check-widgets`, `check-workflow`, `check-tasks`, `check-events`, `check-security`).
- `npm run deploy`: published `learn-mcp-step-16` with `workflow: SALES_REPORT_STEP_16`, `USER_STATE`, `COMPANY_EVENTS`, `AUTH_DB`, `SETTINGS`, both Hyperdrive configs, `AI`, `EVENT_DELIVERY` and both queue consumers.
- Live: full OAuth flow (Allow → token 200 → `tools/list` 200 with 33 tools → `server/discover` 200 advertising `skills`, `events` and `tasks`).

## Prompts to try in Claude and ChatGPT

1. "Cancel report RPT-XXXXXXXX." → first call returns a confirmation prompt asking you to type `CONFIRM` (or a sealed `confirmationToken` for a two-call fallback); nothing is cancelled until confirmed.
2. "Remove member someone@example.test from my company." → admin-only plus the same sealed confirmation; a replayed or changed token is refused.
3. "Show my recent company events." → text carries the untrusted-data notice; injected text in customer/product names is shown as data only.
4. "Check the configured sales threshold." → read-only tool works with `mcp:read`; write tools require `mcp:tools` and pass through the per-user rate limit and audit log.

## Screenshots

Claude (claude.ai) test run of the step 16 connector:

- `claude.png` — read-only `list_recent_events` returning the three company events and the start of the untrusted-data notice appended by `installToolGuards`.
- `claude_test2.png` — "did any event happen now": no new events on 30 December, latest three from 29 December confirmed against the outbox.
- `claude_mcp_step_16.png` — step 16 connector shown as Added / Connected in Claude.

![Step 16 recent events and untrusted-data notice in Claude](claude.png)

`chatgpt.png`: pending (ChatGPT test / client-support note still to be added). A refused-request screenshot (`confirmationToken: "v1.forged.token"` → *"Confirmation refused..."*) and the injection-test pass are also recommended by the checklist.

## Status

Step 16 complete.
