Live MCP URL: https://learn-mcp-step-04.muskanmadni153.workers.dev/mcp

# Step 04 Notes: Authorization with Better Auth and D1

## What I Built

- **Worker:** `learn-mcp-step-04`, Streamable HTTP at `/mcp`, deployed beside steps 01–03.
- **D1 auth database:** `learn-mcp-step-04-auth` (id `b6dc4fb6-e0ae-487b-97a0-aacaa97c02ed`), bound as `AUTH_DB`. It holds only sign-in data: users, sessions, OAuth clients/tokens/consents, JWKS, organizations and members. The 15-table SQLite schema is in `migrations/0001_auth.sql`, generated from the exact plugins we use by `scripts/generate-schema.mjs` (Better Auth's own CLI could not introspect a Workers D1 binding from here).
- **KV notes namespace:** `learn-mcp-step-04-notes` (id `89c991eac5364fefbfd5da5591935ace`), bound as `NOTES`, separate from every earlier step.
- **Better Auth as OAuth authorization server:** `mcp()` from `@better-auth/mcp` (so no second `oauthProvider()`), `jwt()` for the signing key and `/jwks`, `organization()` for companies/members/roles, and `cimd()` for Client ID Metadata Documents. Dynamic Client Registration is enabled only as the fallback for older clients. `refreshTokenReuseInterval: 0` avoids the 30-second rotated-refresh reuse window.
- **Discovery:** protected-resource metadata at `/.well-known/oauth-protected-resource`; authorization-server metadata at `/api/auth/.well-known/oauth-authorization-server` (advertises `client_id_metadata_document_supported: true`). Simple hosted sign-in and consent pages at `/sign-in` and `/consent`.
- **Protected `/mcp`:** `requireMcpAuth` verifies the JWT against Better Auth's keys, checks issuer, audience (`.../mcp`) and expiry, and emits a 401 with `WWW-Authenticate: Bearer resource_metadata=...` when no token is sent. Tokens are never passed through to another service.
- **Identity from the token:** the verified `sub` is the user id; the active company and current membership/role are re-read from D1 on **every** request in `src/identity.ts`. The first sign-in creates a personal company. No tool accepts a company or user id.
- **Tenant-scoped notes:** KV keys are `org:<orgId>:user:<userId>:note:<noteId>` and `list_notes`/`resources/list` only list that prefix. The four notes tools, the `note://{id}` resource and `summarize_notes` prompt all still work.
- **Admin tool:** `list_company_members` checks the role inside the handler on every call (`admin`/`owner` only) and returns a clear 403-style recoverable error for members. Hiding a tool from a list is not authorization.

## Security Review

- Tokens: verified locally against JWKS; signature, `iss`, `aud`, `exp` checked; audience is this server's own `/mcp`, so a token for another server is refused. `legacy: "reject"` on the MCP handler keeps the session-oriented 2025 protocol out.
- Redirect URIs, CORS and OAuth metadata are owned by Better Auth; CIMD documents are fetched through our Workers transport (`src/cimd-fetch.ts`): HTTPS only, no credentials, redirects 301/302/303/307/308 rejected, 304 Not Modified accepted for revalidation.
- Secrets: `BETTER_AUTH_SECRET` is a Wrangler secret in production and a git-ignored `.dev.vars` locally; only `.dev.vars.example` is committed. No secret is in `wrangler.jsonc` or code.
- Least privilege: role and membership are re-read from D1 each request, so removal or demotion takes effect on the next call. No identity is stored in module scope.

## Commands

Run inside `step-04-auth/`:

```bash
npm install                       # Install pinned dependencies
npm run typecheck                 # wrangler types && tsc --noEmit
npm test                          # 4 Vitest tests inside the Workers runtime
npm run dev                       # Local Worker at http://localhost:8787/mcp

# Recreate resources in another account (ids also live in wrangler.jsonc):
npx wrangler kv namespace create learn-mcp-step-04-notes
npx wrangler d1 create learn-mcp-step-04-auth
node scripts/generate-schema.mjs > migrations/0001_auth.sql
npx wrangler d1 migrations apply learn-mcp-step-04-auth --local
npx wrangler d1 migrations apply learn-mcp-step-04-auth --remote

# Secrets (never committed):
npx wrangler secret put BETTER_AUTH_SECRET
npm run deploy
```

## Verification

- `npm run typecheck`: passed, 0 errors.
- `npm test`: 4/4 passed — unauthenticated `/mcp` gets 401 with a discovery challenge; protected-resource metadata and both pages load; CIMD fetcher rejects http, credentials and all five redirect statuses while allowing 304; two seeded users resolve to two different companies and KV prefixes, and one user's note is invisible to the other.
- Live: `/.well-known/oauth-protected-resource` → 200, `/api/auth/.well-known/oauth-authorization-server` → 200 with CIMD support, `/sign-in` and `/consent` → 200, unauthenticated `POST /mcp` → 401 with `WWW-Authenticate: Bearer resource_metadata=...`.

## Connecting from the clients (manual checklist)

1. In Claude, add `https://learn-mcp-step-04.muskanmadni153.workers.dev/mcp` under Customize → Connectors (remove the step 03 connector first on the Free plan). The sign-in page opens; create an account and approve the scopes. Try the five prompts from the earlier steps and confirm only your notes appear.
2. In ChatGPT, add the same URL as a custom MCP server in Plugins/developer mode and sign in. Test ChatGPT's flow against the **deployed** URL — from `wrangler dev` its CIMD document fetch can hit a bot-check page.
3. Save `claude.png` and `chatgpt.png` in this folder, showing sign-in and your own notes.
4. Record the project defence (one tool end to end, one tenant-isolation decision) and add its link here.

## SSO and Enterprise-Managed Authorization (not built here)

`@better-auth/sso` can let a company register its OIDC/SAML identity provider and have staff sign in with company accounts; SSO proves *who* the person is, while this server still assigns their company and role. Enterprise-Managed Authorization is different: the company's IdP gives the AI app an ID-JAG that our auth server would verify against the IdP's published keys, issuer, audience and expiry, map its subject/email to a user and company, and then issue our own token. It decides once which employees may connect, with no per-user consent click. Neither is built here; step 10 and the optional prompt cover them.

## Screenshots

- `claude.png` / `claude_step04.png` — signed in to Claude and using your own notes.
- `claude_mcp_step04.png` — the step 04 MCP connector and its tools in Claude.

## Project defence

Link: _(paste the unlisted YouTube / Loom / shared Drive link here; max 5 minutes, with your voice)_

- [ ] It works: step 04 running in Claude or ChatGPT (under a minute)
- [ ] One tool end to end: input schema → auth → tenant context → KV → response
- [ ] One tenant-isolation decision: where `orgId` comes from, what blocks another company's notes, which test proves it
- [ ] One change you made to Claude's proposal, and why

## Reflection

_What I learned · what was hard and how I got past it · what I will learn next on my own._

## Status

Step 04 complete.
