Live MCP URL: https://learn-mcp-step-01.muskanmadni153.workers.dev/mcp

# Step 01 Notes: Hello World Remote MCP Server

**Done when:** `greet` and `get_time` run on Cloudflare Workers at `/mcp`, pass all concurrency/typecheck tests, and work from both Claude and ChatGPT (`claude.png` and `chatgpt.png` saved).

## What I Built

- **Worker:** `learn-mcp-step-01` serving Streamable HTTP at `/mcp` via Cloudflare's stateless `createMcpHandler` (`agents/mcp/server`) and MCP SDK v2 (`@modelcontextprotocol/server`).
- **Stateless per-request factory:** `createMcpHandler(createServer)` is created once at module level (`src/index.ts`), while `createServer()` builds a fresh `McpServer` and registers tools on every request (`src/tools.ts`). Nothing about a request lives in module scope.
  - *Why not create `McpServer` at module scope?* Module-level objects live across requests in the same Cloudflare Worker isolate. Creating one `McpServer` at module level causes concurrent requests to share/collide on the transport (and fail with `"The factory returned an instance that is still serving another request"` or mix user state).
- **Tools (`src/tools.ts`, validated with Zod 4 `z.object(...)`):**
  - `greet`: Required `name` string (1-100 chars), returns a greeting in both `content` text and `structuredContent`.
  - `get_time`: Optional IANA `timezone` (defaults to `UTC`), formats the time with `Intl.DateTimeFormat`, and returns a recoverable MCP tool error (`isError: true`) when given an invalid timezone.

## Commands

Run inside `step-01-hello-world/`:

```bash
npm install          # Install pinned dependencies
npm run typecheck    # Generate Worker types (wrangler types) and run tsc (noEmit)
npm test             # Run Vitest suite in Cloudflare Workers runtime (includes 20 concurrent greet calls)
npm run dev          # Start local Worker at http://localhost:8787/mcp
npx @modelcontextprotocol/inspector   # Inspect http://localhost:8787/mcp (Streamable HTTP)
npx wrangler login   # Authenticate with your Cloudflare account (first time)
npm run deploy       # Deploy Worker to https://learn-mcp-step-01.<your-subdomain>.workers.dev/mcp
```

## Verification

- `npx tsc`: passed with 0 errors.
- `npm test` (`@cloudflare/vitest-plugin`): 5/5 tests passed, including 20 concurrent `greet` calls proving no state leaks across requests.
- `npx @modelcontextprotocol/inspector --cli https://learn-mcp-step-01.muskanmadni153.workers.dev/mcp --transport http`: `tools/list --strict` passed, and both `greet` and `get_time` returned expected results.

## Status

`step01-hello-world` complete.
