Live MCP URL: https://learn-mcp-step-11.muskanmadni153.workers.dev/mcp

# Step 11 Notes: Per-User State with Durable Objects

## What I Built

- **Worker:** `learn-mcp-step-11`, with its own D1 auth DB (`learn-mcp-step-11-auth`), settings KV, `AI` binding, two Hyperdrive configs and the `USER_STATE` Durable Object binding (`class_name: "UserState"`, migration `v1` / `new_sqlite_classes: ["UserState"]`). `compatibility_date` is `2026-12-22`, the newest date supported by the installed workerd binary.
- **Account limits:** the Cloudflare account had reached its 10-Hyperdrive limit and the Neon shared project its branch limit, so the enterprise tier reuses the step 10 enterprise Hyperdrive config and the shared Neon branch is reused; unused older configs were cleaned up and step 09/10 Hyperdrive connection strings were refreshed. No earlier step was broken.
- **`UserState` Durable Object:** one instance per verified company + user, named `org:<orgId>:user:<userId>` via `userStateName()` — never from tool input. Holds two pieces of small, strongly consistent state:
  - a **draft order** (`customerName`, `items`, `updatedAt`, `submitting`, `submittedOrderId`);
  - an **exact per-user write rate limit**: at most 20 write-tool calls per window, checked inside the object so two simultaneous calls cannot both slip past. `RATE_LIMIT_WINDOW_MS` defaults to 60,000 ms (20/minute) and is set to 300,000 ms (5 minutes) in this deployment so a chat client that paces calls one at a time still hits the limit; 20 per 5 minutes is stricter than 20 per minute, so the README's limit always holds.
  - an **alarm** set 24 hours after the last draft change that clears a stale draft.
- **Draft tools:** `add_to_draft`, `view_draft`, `clear_draft`, `submit_draft`. `submit_draft` validates the draft, writes the order and its lines atomically to Neon through `insertOrder()` and clears the draft only after the order is saved. Idempotency: `beginSubmit` marks the draft as submitting, and `markSubmitted` remembers the order id, so a retry returns the same order instead of creating a duplicate.
- **Rate limit on every write tool:** `add_to_draft`, `clear_draft`, `submit_draft`, `create_order`, `update_company_settings`, `update_company_playbook`, `invite_member`, `remove_member` and `add_policy_document` call `checkWriteLimit()` and return a clear, recoverable error with seconds to wait.
- **Stateless handler:** `/mcp` is still served by `createMcpHandler` created once at module level; the object holds application state behind the verified user id, not an MCP session (unlike the old `McpAgent` pattern).

## Commands

Run inside `step-11-durable-objects/`:

```bash
npm install
npm run typecheck
npm test                      # 13 tests, including 25 simultaneous rate-limit calls
npm run deploy                # applies the UserState migration and deploys
```

To see the Durable Object in the Cloudflare dashboard: **Workers & Pages → learn-mcp-step-11 → Durable Objects → UserState**, where instances appear by their `org:<orgId>:user:<userId>` name.

## Verification

- `npm run typecheck`: passed, 0 errors.
- `npm test`: 13/13 passed — 3 new Durable Object tests (tenant-scoped naming, draft persistence and idempotent submit marker, and exactly 20 allowed out of 25 **simultaneous** `checkWriteLimit` calls) plus all inherited skills, retrieval, tenancy and widget tests; `query-check`, `check-tools` and `check-widgets` pass.
- Deploy output shows `env.USER_STATE (UserState)`, `AUTH_DB`, `SETTINGS`, both Hyperdrive configs and `AI` bindings.

## Prompts to try in Claude and ChatGPT

1. "Start a draft for Karachi Foods with 2 Widget A." → `add_to_draft`.
2. "Add 1 Widget B to the draft." → second `add_to_draft`, same object.
3. "What's in my draft?" → `view_draft` shows both lines.
4. "Submit the draft." → `submit_draft` writes the order to Neon, clears the draft, returns the order id.
5. "Clear my draft." → `clear_draft`.
6. To hit the limit: make **25 write-tool calls in one minute** (for example add/clear draft repeatedly). Some clients run "parallel" calls one after another while the window refills, so the unit test uses truly simultaneous calls to prove the exact limit.

## Screenshots

- `claude.png` — draft order over several messages (`Widget A x 2`, `Widget B x 1`) submitted as `ORD-DF8D0B56`, total 350.00, draft cleared.
- `claude-testing-rate-limit.png` — 25 rapid `add_to_draft` calls: calls 1–20 succeeded, call 21 refused with *"Rate limit reached: at most 20 write calls per 5 minute(s). Try again in about 215 second(s); retrying sooner will not work."*
- `claude-mcp-step-11.png` — the step 11 MCP connector in Claude.

## Status

Step 11 complete.
