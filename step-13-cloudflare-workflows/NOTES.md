Live MCP URL: https://learn-mcp-step-13.muskanmadni153.workers.dev/mcp

# Step 13 Notes: Durable Jobs with Cloudflare Workflows

## What I Built

- **Worker:** `learn-mcp-step-13` — step 12 code plus the `SALES_REPORT` Workflow binding (`SalesReportWorkflow` exported from `src/index.ts`), its own D1 auth DB (`learn-mcp-step-13-auth`, id `274c7b88-9bdf-44b5-9fc9-4221e9c7a31b`) and settings KV (`14cb59a00d63432e8cbd53eda0f51f2c`), plus step‑numbered queues `learn-mcp-step-13-order-imports` and `-dlq`.
- **Account limits:** Hyperdrive (10) and Neon shared-branch limits were reached, so this step reuses the step 11 shared and step 10 enterprise Hyperdrive configs and Neon branches. Migration `0011_reports.sql` is additive (one RLS-protected `reports` table + grants), so step 12 keeps working. `compatibility_date` is `2026-12-22`, the newest date accepted by the installed local `workerd` binary.
- **`SalesReportWorkflow` (`src/report-workflow.ts`)**: one durable job with named steps whose results are saved, so a crash or redeploy resumes instead of restarting:
  1. `read_orders` — reads a year of order lines in deterministic pages of 200 through the step 7 tenant router.
  2. `compute_totals` — fixed, tenant-scoped SQL for monthly, product and customer totals.
  3. `settle` — `step.sleep("2 seconds")` (no CPU while paused).
  4. `save_report` — `INSERT ... ON CONFLICT DO NOTHING` into `reports` with forced RLS, so a retry is idempotent.
  5. `wait_approval` — `step.waitForEvent({ type: "report-approved", timeout: "10 minutes" })`; on timeout the report is marked `expired`.
  6. `publish` — re-checks in D1 that the approver is still an admin/owner of the company and the starter is still a member; if not, marks the report `refused` with a reason. Otherwise sets `published` and `approved_by`.
- **Three tools (`src/reports.ts`)**: `start_sales_report` (returns `reportId` and `runId` immediately, workflow params carry the step 7 tenant envelope plus routing decision from the verified token), `get_report_status` (workflow status + report summary, only the starter's own company runs), `approve_report` (admin/owner only, sends the approval event to the caller's own company run).
- **Stateless handler:** `/mcp` remains `createMcpHandler`; the Workflow holds the job's durable state, and `reports` holds the result in Neon under forced RLS.

## Commands

Run inside `step-13-cloudflare-workflows/`:

```bash
npm install
npm run typecheck
npm test                      # 23 tests + query, tool-input, widget and workflow checks
npm run deploy                # deploys the Worker with SALES_REPORT and both queue consumers
node scripts/migrate.mjs      # applies db/migrations/*.sql to DATABASE_URL (owner connection)
```

## Verification

- `npm run typecheck`: passed, 0 errors.
- `npm test`: 23/23 passed across 6 files (including 2 new `test/workflow.test.ts` tests: idempotent report save under forced RLS, cross-company hiding, and D1 admin re-check), plus `query-check` (18 SQL strings), `check-tools`, `check-widgets` and `check-workflow` (six named steps, sleep, approval event, idempotent save, three tools).
- `npm run deploy`: published `learn-mcp-step-13` with `SALES_REPORT`, `USER_STATE`, `AUTH_DB`, `SETTINGS`, both Hyperdrive configs, `AI` and both queue consumers.
- Live: `/sign-in` 200, unauthenticated `POST /mcp` 401.

## Prompts to try in Claude and ChatGPT

1. "Start a year-end sales report for my company." → `start_sales_report` returns a `runId` right away.
2. "Check the status of report run <runId>." → `get_report_status`; repeat until `awaiting_approval`, then it shows the monthly/product/customer summary.
3. "Approve report run <runId>." → `approve_report` (admin only; member gets 403). Then `get_report_status` shows `published`.
4. "Can you publish a report from another company?" → refused; only your company's `runId` is found.

To watch runs in the Cloudflare dashboard: **Workers & Pages → learn-mcp-step-13 → Workflows → SALES_REPORT** (each instance shows its steps, sleep, waiting-for-event and status). A failed step is retried automatically; `step.do` results from completed steps are reused rather than recomputed.

## Screenshots

Claude (claude.ai) test run of the step 13 connector:

- `claude.png` — starting a year-end sales report: `RPT-E916B63F`, run `report-5c0a0a48-b405-43f5-87d3-91e319f49fff`, awaiting admin approval.
- `claude_approve_test.png` — status check showing `RPT-E916B63F` published and the workflow complete.
- `claude_mcp_step_13.png` — step 13 connector in Claude.

![Step 13 report started in Claude](claude.png)

![Step 13 report published in Claude](claude_approve_test.png)

`chatgpt.png`: pending (ChatGPT test / client-support note still to be added).

## Status

Step 13 complete.
