Live MCP URL: https://learn-mcp-step-14.muskanmadni153.workers.dev/mcp

# Step 14 Notes: Long-Running Work with Tasks

## What I Built

- **Worker:** `learn-mcp-step-14` — step 13 code plus the MCP Tasks extension (`io.modelcontextprotocol/tasks`) as the standard face for the durable sales-report Workflow.
- **Account limits:** the account has reached the free plan's 10 D1 databases, 10 Hyperdrive configs and Neon shared-branch limit, so this step reuses step 13's D1 auth DB (`learn-mcp-step-14-auth`, id `274c7b88-9bdf-44b5-9fc9-4221e9c7a31b`), its Hyperdrive configs and Neon branches, with its own settings KV (`95c854d7da2645aab2384bc18bf7a4b5`) and its own step-numbered queues (`learn-mcp-step-14-order-imports` and `-dlq`). Everything added to Neon is additive, so step 13 keeps working. Because the D1 auth DB is shared, `BETTER_AUTH_SECRET` **must match step 13's secret**: Better Auth's `jwks` row holds a private key encrypted with that secret, so a different secret makes `/api/auth/oauth2/token` fail with `Failed to decrypt private key` after Allow. Both workers keep distinct `BETTER_AUTH_URL` values, so their JWT audiences (`.../step-13/mcp` vs `.../step-14/mcp`) stay separate.
- **`src/task-protocol.ts`:** HTTP-level JSON-RPC interceptor for the Tasks wire vocabulary (the installed MCP SDK v2 has no runtime for the 2026 Tasks methods):
  - `server/discover` advertises `capabilities.extensions["io.modelcontextprotocol/tasks"] = {}`.
  - `tools/call` on `generate_sales_report` returns `CreateTaskResult` (`resultType: "task"`, `taskId`, `status: "working"`, `ttlMs`, `pollIntervalMs`) **only** when the client declares the extension in `_meta["io.modelcontextprotocol/clientCapabilities"].extensions`. Otherwise the request passes through to the plain tool.
  - `tasks/get` and `tasks/result` map the Workflow instance status, the tenant-scoped `reports` row and KV progress into `working`, `input_required`, `completed`, `failed` or `cancelled`, with real step progress in `statusMessage` and the saved `CallToolResult` on completion.
  - `tasks/update` answers the `input_required` elicitation form: checks that the starter is still a member of the company in D1, then sends `report-approved` to the Workflow or cancels the task on decline / removal.
  - `tasks/cancel` terminates the Workflow instance and marks the report `cancelled`; `tasks/list` lists the caller's company tasks. Every method checks company ownership through forced RLS and returns the same `"Unknown task."` error for a foreign or missing ID.
- **`SalesReportWorkflow` (`src/report-workflow.ts`):** seven named steps (`read_orders`, `compute_totals`, `settle`, `save_report`, `request_confirmation`, `wait_approval`, `publish`), saving progress in KV and an elicitation form for `input_required`; `publish` re-checks D1 membership/role before publishing and respects cancellation.
- **Tools (`src/reports.ts`, `src/report-cancel.ts`):** `generate_sales_report` (task-capable), `start_sales_report`, `get_report_status`, `approve_report` and `cancel_report` stay as the fallback for clients without Tasks support. `cancel_report` accepts a report ID (`RPT-...`) or run ID (`report-...`), allows only the starter or a company admin/owner, terminates the Workflow run through the same path as `tasks/cancel`, and marks the report `cancelled`.
- **`TaskStatus` widget (`widgets/task-status.tsx`, `ui://widgets/task-status.html`):** shows the three progress stages, current status message and the finished monthly totals. All four widget bundles are self-contained.

## Commands

Run inside `step-14-tasks/`:

```bash
npm install
npm run typecheck
npm test                      # 29 tests + query, tool-input, widget, workflow and task checks
npm run build:widgets         # four self-contained ui:// bundles
npm run deploy                # deploys the Worker with SALES_REPORT and both queue consumers
```

## Verification

- `npm run typecheck`: passed, 0 errors.
- `npm test`: 29/29 passed across 7 files, including 6 `test/tasks.test.ts` tests: extension advertised in `server/discover`, a foreign company's task ID refused by both `tasks/get` and `tasks/cancel`, cancelling terminates the Workflow run, starter removal while waiting cancels instead of approving, `input_required` includes the elicitation form, and `cancel_report` refuses a foreign company and cancels by report ID for the owner.
- `npm run deploy`: published `learn-mcp-step-14` with `workflow: SALES_REPORT`, `USER_STATE`, `AUTH_DB`, `SETTINGS`, both Hyperdrive configs, `AI` and both queue consumers.
- Live: `/sign-in` 200, unauthenticated `POST /mcp` 401, unauthenticated `tasks/get` 401. Full OAuth flow verified end to end (register → sign-up → sign-in with an autofilled Name → authorize → Allow on `/consent` → token 200 → `tools/list` 200 with 27 tools → `server/discover` 200 advertising `io.modelcontextprotocol/skills` and `io.modelcontextprotocol/tasks`). The sign-in and invitation pages now always try `sign-in/email` first and only fall back to `sign-up/email` for a new account, so a browser-autofilled Name never triggers `User already exists. Use another email.`

## Client support (client matrix)

The [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix) does not list Tasks support for claude.ai, Claude Desktop or ChatGPT yet (Claude announced GA for Tasks on Pro/Max/Ultra on 2026-11-24; rollout to Team/Enterprise and ChatGPT is still in progress). In those clients the Tasks handshake is skipped automatically and the step 13 fallback tools (`start_sales_report`, `get_report_status`, `approve_report`) do the same work. A Tasks-capable client declares `io.modelcontextprotocol/tasks` in its request capabilities and receives the task handle instead.

## Prompts to try in Claude and ChatGPT

1. "Start a year-end sales report for my company." → `generate_sales_report` fallback returns `reportId` and `runId` right away.
2. "Check the status of report run <runId>." → `get_report_status`; repeat until `awaiting_approval`, with monthly/product/customer totals.
3. "Approve report run <runId>." → `approve_report` (admin/owner only; member gets 403) → status `published`.
4. "Cancel report RPT-782CBE53." (or "Cancel report run <runId>.") → `cancel_report` terminates the Workflow run and marks it `cancelled`; `tasks/cancel` does the same on Tasks-capable clients. Another company or an unauthorized member is refused, and an already published report cannot be cancelled.

In the Cloudflare dashboard: **Workers & Pages → learn-mcp-step-14 → Workflows → SALES_REPORT** shows all seven steps, `step.sleep`, `step.waitForEvent` and the final status.

## Screenshots

Claude (claude.ai) test run of the step 14 connector:

- `claude.png` — approving report `RPT-1B66EC76` → "Report RPT-1B66EC76 is approved and now published."
- `claude_generate_summary_test.png` — starting a year-end sales report and seeing the monthly/product/customer summary.
- `claude_check_status_test.png` — checking report status through `get_report_status`.
- `claude_cancel_report_test.png` — `cancel_report` cancelling `RPT-E4CD6595` and terminating its Workflow run.
- `claude_mcp_step14.png` — step 14 connector in Claude.

![Step 14 report approved and published in Claude](claude.png)

![Step 14 report cancelled in Claude](claude_cancel_report_test.png)

`chatgpt.png`: pending (ChatGPT test / client-support note still to be added).

## Status

Step 14 complete.
