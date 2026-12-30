# Step 17: Architecture Boundaries

From step 17, coding agents write most of the code and nobody reads every line.
These are the few boundaries that govern the shape of this server. **`scripts/check-architecture.sh`**
(and `scripts/check-architecture.mjs`, used by `npm test`) fails on any crossing.
Never change a rule and the code it governs in the same change.

## Boundaries

1. **Database driver and transactions — `src/db.ts` only.** Only `src/db.ts` may
   `import { Client } from "pg"`, call `createClient`, call `set_config`, or open
   `BEGIN`/`COMMIT`. Every query goes through `forTenant` / `query` with a
   `TenantContext` so forced row-level security is set per transaction. Tools,
   resources, widgets, skills and extension handlers never import `pg`.
2. **Tenant identity — `src/tenant.ts` and `src/index.ts`.** `TenantContext` is
   resolved once per request from the verified token in `src/index.ts` via
   `resolveTenant`; no tool, resource or prompt accepts an `orgId` or `userId`
   input field. KV keys and Durable Object names start with the company ID.
3. **Secrets — `src/auth.ts`, `src/confirmation.ts` and `src/index.ts` only.**
   `env.BETTER_AUTH_SECRET` is used only in `createAuth`, `env.REQUEST_STATE_KEY`
   only in `requestStateCodecFor`, and `env.DATABASE_URL` only in migration
   scripts outside `src/`. No secret is ever logged or returned in a tool result.
4. **Scopes and audit — `src/security.ts` only.** `installToolGuards` wraps every
   registered tool once with `requireScopes`, `writeAudit` and `logStructured`.
   Destructive tools are listed in `src/index.ts` and sealed by
   `src/confirmation.ts` (the only file calling `createRequestStateCodec`).
5. **Widgets — `widgets/` only.** React widgets bundle into self-contained
   `ui://` HTML, render host theming, and never import the database driver or
   read secrets.
6. **Background work — queue and Workflow handlers.** Every queue message and
   Workflow run carries the step 7 tenant envelope; handlers re-check current
   D1 membership and role right before any consequential action.

## What the automated check cannot catch

A grep-based check cannot prove semantic properties: it cannot tell whether a
query forgot a `WHERE org_id` clause, whether a subscription check re-runs at
delivery time, whether a tool description selects the right model behaviour,
or whether a widget leaks data through a host bridge. Those are covered by the
cross-tenant test suite, the security tests, the evals and manual review.
