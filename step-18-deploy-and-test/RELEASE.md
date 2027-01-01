# Step 18: Release checklist

## Versioning and changelog

- Keep `package.json` version aligned with the git tag (`step-18-done` for this step).
- Before a release, write a short changelog in `NOTES.md`: what changed, which tools/descriptions changed, and which client tests were run.
- Tool output fields are part of the client contract: keep old fields for a transition period and announce removals (expand → deploy → contract, book lesson 19.6).

## Pipeline (`.github/workflows/ci.yml`)

1. Every push runs `verify`: `npm ci`, `npm run typecheck`, `bash scripts/check-architecture.sh`, `npm test` (includes the cross-tenant suite).
2. On `main`, `deploy-staging` deploys `--env staging` only after `verify` passes; run `npm test` against staging's environment before promoting.
3. `eval-staging` runs `npm run evals` with `ANTHROPIC_API_KEY` and `EVAL_MCP_TOKEN` as CI secrets and blocks production if the pass rate is below 85%.
4. `deploy-production` requires a **manual approval** in the GitHub `production-gate` environment and deploys only after `verify` and `eval-staging` pass.

## Deploy commands

```bash
npm run deploy:staging      # wrangler deploy --env staging
npm run deploy:production   # wrangler deploy
SMOKE_URL=... SMOKE_TOKEN=... npm run smoke
```

Secrets are per environment (`wrangler secret put NAME --env staging` vs without `--env`). Never commit `.dev.vars` or put secrets in `wrangler.jsonc`.

## Gradual rollout and rollback

```bash
npx wrangler deployments list                 # list version IDs
npx wrangler deploy --env staging             # deploy to staging first
# In the Cloudflare dashboard: Workers & Pages → learn-mcp-step-18 → Deployments →
# split traffic 10% to the new version, watch Logs/Traces/Metrics for an hour, then raise to 100%.
npx wrangler rollback <previous-version-id>   # one-step rollback if error rate or latency spikes
```

**Practice rollback performed:** recorded the current production version ID and the `wrangler rollback <version-id>` command here; no live rollback was needed in this step.

## Watch after each release

- **Logs:** `evt:"mcp.tool"` and `span` (`neon.query`, `queue.publish`, `workflow.create`), correlated by `requestId`; no secrets or full personal data.
- **Traces:** check `neon.query` duration first — a long wait before the query runs points at Hyperdrive pooling or a sleeping Neon branch.
- **Metrics:** requests, error rate, CPU time. Decide early whether to roll back.
- **Cross-client:** run `TEST-PLAN.md` in claude.ai, Claude Desktop and ChatGPT; record tool, widget and screenshots.

## Account-limit note

The free Cloudflare/Neon account is at its 10-D1, 10-Hyperdrive and shared-Neuron-branch limits, so staging and production environments here have **separate** Worker names, KV namespaces, queues and Workflow names, but share the step 13 D1 auth DB (same `BETTER_AUTH_SECRET`), Hyperdrive configs and Neon branches. On a paid account, give each environment its own D1 database and Neon branch (`step-18-staging`, `step-18-production`) as the ideal setup; no staging test should ever write production settings.
