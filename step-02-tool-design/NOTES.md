Live MCP URL: https://learn-mcp-step-02.muskanmadni153.workers.dev/mcp

# Step 02 Notes: Designing Good Tools

**Done when:** four well-designed notes tools (`list_notes`, `get_note`, `create_note`, `delete_note`) run on Cloudflare Workers at `/mcp`, store notes in Workers KV, pass all typecheck/tests, and get picked correctly by the model in Claude and ChatGPT (`claude.png`, `chatgpt.png`).

## What I Built

- **Worker:** `learn-mcp-step-02`, deployed to `https://learn-mcp-step-02.muskanmadni153.workers.dev/mcp` with Streamable HTTP served by Cloudflare's stateless `createMcpHandler` and MCP SDK v2 (`@modelcontextprotocol/server` 2.4.0). It deploys beside step 01, which keeps working.
- **KV namespace:** `learn-mcp-step-02-notes`, id `02738fd4f42c4e4181f1c9f8cdf35727`, bound as `NOTES` in `wrangler.jsonc`. Notes are stored under keys `note:<uuid>` and listed with `kv.list({ prefix: "note:" })`, so no note data lives in the Worker's memory or in module scope.
- **Stateless per-request factory:** `createMcpHandler(createServer)` is created once at module scope (`src/index.ts`). `createServer()` builds a fresh `McpServer` and registers the four tools on every request. `env.NOTES` is read through `import { env } from "cloudflare:workers"`; the KV namespace binding is durable and shared by every copy, so it is not request state.
- **Tools (`src/notes.ts`):** one Zod 4 `z.object(...)` schema per input, output and structured result, so the TypeScript type, run-time check and JSON Schema cannot drift apart.
  - `list_notes` — paged summaries (`limit` 1–50, default 10, `cursor`), newest first, with short previews; `readOnlyHint: true`.
  - `get_note` — full text by id; missing id returns `isError: true` with a suggestion to call `list_notes`; `readOnlyHint: true`.
  - `create_note` — required trimmed `title` (1–120) and `text` (1–5000), optional bounded `tags`; `idempotentHint: false`.
  - `delete_note` — deletes by id, refuses unknown ids, `destructiveHint: true` so the host can confirm first.
- **Structured output:** every tool returns `structuredContent` matching its output schema plus a short text summary. Note text is labelled `source: "user-supplied note"` and called out as untrusted data, not instructions, in the human-readable text.
- **Bad/good comparison:** `src/bad-design.ts` is a deliberately vague `data` tool with no description, a loose schema, no annotations and no useful errors. It is never registered. `COMPARISON.md` explains why the real tools get picked and called correctly.

## Commands

Run inside `step-02-tool-design/`:

```bash
npm install           # Install pinned dependencies
npm run typecheck     # wrangler types && tsc --noEmit (NOTES binding appears in Env)
npm test              # 9 Vitest tests inside the Workers runtime
npm run dev           # Local Worker at http://localhost:8787/mcp
npx @modelcontextprotocol/inspector   # Inspect the local /mcp endpoint
npm run deploy        # Deploy to https://learn-mcp-step-02.<subdomain>.workers.dev/mcp
```

If you need to recreate the KV namespace in a different account:

```bash
npx wrangler kv namespace create learn-mcp-step-02-notes
# Put the printed id in wrangler.jsonc under kv_namespaces → binding NOTES
```

## Verification

- `npm run typecheck`: passed, 0 errors. Generated `worker-configuration.d.ts` contains `NOTES: KVNamespace`.
- `npm test`: 9/9 passed — tool list and annotations, create/get/list/delete, recoverable errors, invalid input, untrusted-data labelling, cursor pagination and 12 concurrent note creations with no cross-request leaks.
- Live `tools/list` over the deployed `/mcp` URL returned the four tools with their descriptions, input/output schemas and annotations.
- Live create → get → delete → list smoke test on the deployed Worker passed (KV write and read are visible across requests).

## Prompts to test tool selection (run in Claude and ChatGPT, without naming a tool)

Tools under test:

- `list_notes` – Lists saved notes with their IDs, contents, and creation timestamps.
- `get_note` – Retrieves a specific note using its ID.
- `create_note` – Creates a note using its content.
- `delete_note` – Deletes a note using its ID.

1. "Write down that I called Ali at Karachi Foods and they want a price list on Friday."
2. "What notes do I have so far? Just show me a short list."
3. "Remind me about the Karachi Foods note — what did I write exactly?"
4. "Save a follow-up for next week with a tag for pricing."
5. "That note was a mistake, remove it."

If a tool is never picked, add the user's own words from that prompt to the start of its name or description (see `COMPARISON.md`).

## Screenshots

- `claude_mcp_step02.png` — Claude MCP connector showing the step-02 server and its tools.
- `claude_step_02.png` — Claude choosing the correct notes tool for a user prompt.

## Status

Step 02 built, typechecked, tested, deployed and smoke-tested on the live `/mcp` URL. Claude screenshots added
