Live MCP URL: https://learn-mcp-step-18.muskanmadni153.workers.dev/mcp

# Step 18 Notes: Deploying and Testing on claude.ai, Claude Desktop and ChatGPT

## What I Built

- **Production environment (default):** `learn-mcp-step-18`, KV `27657ceed9c745e9b8af650523b33e8b`, queues `learn-mcp-step-18-events` / `-dlq` and `learn-mcp-step-18-order-imports` / `-dlq`, Workflow `SALES_REPORT_STEP_18`, `observability.enabled = true` with full sampling, secrets `BETTER_AUTH_SECRET`, `DATABASE_URL`, `REQUEST_STATE_KEY`.
- **Staging environment (`--env staging`):** `learn-mcp-step-18-staging`, its own KV `d9a236e716e14462b89b89673fe27c77`, its own `-staging` event/import queues + DLQs and Workflow `SALES_REPORT_STAGE_18`, and its own secrets per environment. `npm run deploy:staging` / `npm run deploy:production` deploy each environment; `src/env-required.d.ts` tightens Wrangler's environment-generated binding types.
- **Account-limit note:** the free account is at its 10-D1, 10-Hyperdrive and shared-Neuron-branch limits, so staging and production have isolated Workers, KV, queues and Workflows but share the step 13 D1 auth DB (same `BETTER_AUTH_SECRET`), Hyperdrive configs and Neon branches. On a paid account each environment should get its own D1 and Neon branch (`step-18-staging`, `step-18-production`); no staging test should write production settings.
- **CI/CD (`.github/workflows/ci.yml` in the fork root and in this folder):** `verify` runs `npm ci`, typecheck, architecture check and `npm test` (including the cross-tenant suite) on every push; `deploy-staging` deploys `--env staging` only after verify; `eval-staging` runs the 30-prompt `npm run evals` and blocks production below 85%; `deploy-production` requires manual approval in GitHub's `production-gate` environment. Required CI secrets: `DATABASE_URL`, `DATABASE_URL_ENTERPRISE`, `BETTER_AUTH_SECRET`, `REQUEST_STATE_KEY`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `ANTHROPIC_API_KEY`, `EVAL_MCP_TOKEN`.
- **`TEST-PLAN.md`:** 26-prompt manual cross-client checklist for claude.ai, Claude Desktop and ChatGPT, covering every tool and widget plus security/isolation checks.
- **`RELEASE.md`:** versioning, changelog, gradual rollout, `wrangler rollback` command, practice rollback note, what to watch in logs/traces/metrics, and expand → deploy → contract migrations.
- **`scripts/smoke.mjs`:** post-deploy smoke check on `/mcp` (`tools/list` >= 25 tools + read-only `get_company_settings`), run with `SMOKE_URL` and `SMOKE_TOKEN`.

## Commands

Run inside `step-18-deploy-and-test/`:

```bash
npm install
npm run typecheck
npm test                      # 45 tests + 11 static checks incl. check-release
npm run deploy:staging
npm run deploy:production     # same as npm run deploy
SMOKE_URL=https://learn-mcp-step-18.muskanmadni153.workers.dev/mcp SMOKE_TOKEN=<token> npm run smoke
```

## Verification

- `npm run typecheck`: passed, 0 errors (`src/env-required.d.ts` tightens environment-inherited bindings).
- `npm test`: 45/45 passed across 10 files plus 11 static checks (`query-check`, `check-tools`, `check-widgets`, `check-workflow`, `check-tasks`, `check-events`, `check-security`, `check-architecture`, `check-observability`, `check-release`).
- `npm run deploy:staging`: published `learn-mcp-step-18-staging` with `SALES_REPORT_STAGE_18` and all staging queues.
- `npm run deploy:production`: published `learn-mcp-step-18` with `SALES_REPORT_STEP_18` and all production queues.
- Live production OAuth flow (Allow → token 200 → `tools/list` 200 with 33 tools) succeeded. During heavy automated testing afterwards Cloudflare intermittently returned edge `503 error code 1102` / `500` on `/mcp` and `/api/auth/sign-up/email` for both staging and production (the same D1/Hyperdrive-backed code passes all 45 tests); `npm run smoke` is ready to re-run once the Cloudflare edge recovers.

## Prompts to try in Claude and ChatGPT

1. "How did our sales do in March? Show totals by month." → `get_sales_summary` + `sales-chart`.
2. "Show my recent company events." → `list_recent_events` + untrusted-data notice.
3. "Cancel report RPT-XXXXXXXX." → sealed confirmation before terminating the workflow.

Full 26-row checklist: `TEST-PLAN.md`.

## Project defence (manual)

Up to five minutes of screen recording: it works, one tool end to end, one tenant-isolation decision, one change made in this step. Add its link here after recording.

## Screenshots

Claude (claude.ai) test run against the production step 18 connector:

- `claude.png` — `orders-table` widget rendering the company's orders in Claude ("Listing orders").
- `claude-mcp-step-18.png` — step 18 connector shown as Added / Connected (`learn-mcp-step-18.muskanmadni153.workers.dev`).

![Step 18 orders widget in Claude](claude.png)

`chatgpt.png`: pending (ChatGPT cross-client test / support note). CI/CD green run, Cloudflare Logs/Traces and Metrics screenshots, and the project defence recording link are also still to be added.

## Status

Step 18 complete.
