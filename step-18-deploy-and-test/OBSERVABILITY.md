# Step 17: Observability — where to look when something breaks

## What is emitted

- **`mcp.tool` structured JSON log** (one per tool call, from `installToolGuards` in `src/security.ts`): `evt`, `ts`, `tool`, `org`, `user`, `outcome` (`ok`, `error`, `exception`), `error_type` on exceptions, `duration_ms`. Never arguments, tokens, connection strings or full personal data. `error_type` is an exception class name only.
- **`span` structured JSON log** (OpenTelemetry-style) from `withSpan` in `src/observability.ts`: `span_kind` (`neon.query`, `queue.publish`, `workflow.create`), `span_id`, `requestId`, `org`, `outcome`, `duration_ms`, `error_type`. This runtime does not expose the newer `trace()` custom-span API, so spans are emitted as structured logs and correlated with the step 7 `requestId` carried in every queue message and Workflow param.
- **`queue.consumer` log** from `src/queue-consumer.ts` and `src/event-delivery.ts`: `queue`, `org`, `user`, `requestId` — links a producer's `span` to the consumer's work.
- **`audit_log` table in Neon** (RLS-protected, `0013_audit.sql`): durable record of `org_id`, `user_id`, `tool`, `outcome`, `duration_ms`, `at`, queryable per company.
- **Cloudflare Workers Logs, Traces and Metrics**: enabled in `wrangler.jsonc` (`observability.enabled = true`, `head_sampling_rate = 1`).

## Where to look

1. **One user reports "the tool said done but nothing was saved":** Cloudflare dashboard → **Workers & Pages → learn-mcp-step-18 → Logs**, filter `evt:"mcp.tool"` and `tool:"create_order"`, then `org`/`user`. Check `outcome` and `duration_ms`; follow the matching `span` lines (`neon.query`, `queue.publish`, `workflow.create`) with the same `requestId`.
2. **Slow calls:** in **Traces**, look at the `neon.query` span's `duration_ms`. If most of the time is spent before the query runs, check Hyperdrive pooling and whether the Neon branch is asleep (book lesson 19.17), not the SQL indexes.
3. **Background import or event delivery:** search `queue.consumer` with the `requestId` from the producer's `span`. Queue retries are logged as `Order-import message failed, retrying:` / `Event delivery failed, retrying:`; permanent errors go to the DLQ and are acked with a reason.
4. **Usage and errors over time:** **Metrics & Analytics** on the Worker shows request volume, error rate, CPU time and subrequests. `audit_log` in Neon gives a per-company, per-user tool history.
5. **CI failures:** `.github/workflows/ci.yml` runs `npm run typecheck`, `bash scripts/check-architecture.sh` and `npm test` (Vitest in the Workers runtime with real bindings, including the cross-tenant suite) on every push. Add `DATABASE_URL`, `DATABASE_URL_ENTERPRISE`, `BETTER_AUTH_SECRET` and `REQUEST_STATE_KEY` as GitHub Actions secrets for the full test job; without `DATABASE_URL` the Neon-backed tests are skipped in CI and run locally.

## Never log

Passwords, tokens, `BETTER_AUTH_SECRET`, `REQUEST_STATE_KEY`, Hyperdrive/Neon connection strings, tool arguments, full customer records or payment details. `logStructured` allowlists attribute names to prevent accidental leaks.
