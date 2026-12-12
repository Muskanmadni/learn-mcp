Live MCP URL: https://learn-mcp-step-03.muskanmadni153.workers.dev/mcp

# Step 03 Notes: Resources and Prompts

**Done when:** the step-02 notes tools still work, each note is also a `note://{id}` resource, `summarize_notes` is a prompt with an optional tag, list-changed notifications are sent when notes change, and everything is tested in Claude, ChatGPT and the MCP Inspector.

## What I Built

- **Worker:** `learn-mcp-step-03`, deployed to `https://learn-mcp-step-03.muskanmadni153.workers.dev/mcp` with Stateless Streamable HTTP (`createMcpHandler` + MCP SDK v2). Steps 01 and 02 keep their own Workers.
- **KV namespace:** `learn-mcp-step-03-notes`, id `0076f015bfde49eeb5375ab186c9409e`, bound as `NOTES`. The server is still stateless: a fresh `McpServer` per request, KV as the only durable store.
- **Tools (`src/notes.ts`, unchanged from step 02):** `list_notes`, `get_note`, `create_note`, `delete_note` — the model picks these. Creating or deleting a note now also calls `mcpHandler.notify.resourcesChanged()`.
- **Resources (`src/resources.ts`):** resource template `note://{id}`; `resources/list` lists the notes with their URIs, names and `text/plain` MIME type; `resources/read` returns the full note text, labelled as untrusted user data. Missing notes raise a resource-not-found error. Completion for the `id` variable suggests existing ids.
- **Prompt (`src/prompt.ts`):** `summarize_notes` with an optional `tag` argument. `prompts/get` returns *messages*, not a finished summary — the model still does the work with the notes tools and resources.
- **Capabilities:** the server advertises `resources.listChanged` and `prompts.listChanged`. Notifications travel through the module-level handler's `notify` controls to clients with an open `subscriptions/listen` stream on this same handler; with no stream open the call is a harmless no-op, which is fine for a stateless Worker.

## Who controls what (tool, resource or prompt?)

| Feature | Primitive | Why |
| --- | --- | --- |
| Create, delete and search notes | Tool | The model decides when to act, passes arguments and gets structured results. |
| One saved note at `note://{id}` | Resource | Fixed address, read-only; the app or user chooses to attach it. Reading never changes data. |
| Weekly review of notes | Prompt | A person picks it from a menu and supplies the optional tag; it returns a message template. |
| Future reusable "how to review notes" procedure | Skill (step 10) | The model loads it only when the task needs it, which works better across clients. |

Nothing needs to move yet. If ChatGPT hides resources or prompts, the same note data remains reachable through `list_notes` and `get_note`.

## Why prompts are rarely used today

Prompts are still in the MCP spec and are not deprecated, but few clients expose a good prompt menu, so a procedure a person has to pick from a menu often goes unused. A skill served over MCP (`skill://`, step 10) is different: the user does not pick it; the model loads it when the task calls for it, and it travels with the connector, so it behaves the same in more clients.

## Commands

Run inside `step-03-resources-and-prompts/`:

```bash
npm install           # Install pinned dependencies
npm run typecheck     # wrangler types && tsc --noEmit
npm test              # 8 Vitest tests (tools, resources, prompts, 12 concurrent calls)
npm run dev           # Local Worker at http://localhost:8787/mcp
npx @modelcontextprotocol/inspector   # Inspect the local /mcp endpoint
npm run deploy        # Deploy to https://learn-mcp-step-03.<subdomain>.workers.dev/mcp
```

To watch a list-changed notification arrive, run `npm run dev`, keep this stream open in one terminal:

```bash
curl -N -X POST http://localhost:8787/mcp \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"subscriptions/listen","params":{}}'
```

Then create a note from a second terminal:

```bash
curl -X POST http://localhost:8787/mcp \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"create_note","arguments":{"title":"Notify test","text":"Watching the stream."}}}'
```

## Verification

- `npm run typecheck`: passed, 0 errors. `worker-configuration.d.ts` contains `NOTES: KVNamespace`.
- `npm test`: 8/8 passed — four tools kept, `note://{id}` template listed, resources/list + resources/read, prompt list + prompt/get, invalid prompt arguments rejected, and 12 concurrent note creations with no cross-request leaks.
- Live `/mcp` smoke test: `tools/list` → four tools, `resources/templates/list` → `note://{id}`, `prompts/list` → `summarize_notes`, create → `resources/list` shows the URI → `resources/read` returns its text → `prompts/get` returns messages → delete. All passed.

## Client test prompts

1. "Save a note: called Ali at Karachi Foods, wants a price list on Friday."
2. "Attach my Karachi Foods note so I can see it." (resource, if the client shows an attach menu)
3. "Run /summarize_notes for the pricing tag." (prompt, where the client offers a slash menu)
4. "What notes do I have?" (falls back to `list_notes` when a client hides resources)
5. "Remove that note I just made." (`delete_note`)

If a client doesn't show resources or prompts, use the MCP Inspector against the live `/mcp` URL: call `resources/templates/list`, `resources/list`, `resources/read`, `prompts/list` and `prompts/get` directly.

## Screenshots

- `claude.png` / `claude-step03.png` — note attached as a resource and the prompt run in Claude.
- `mcp-inspector.png` — resources and prompts checked in the MCP Inspector.

## Reflection

_What I learned · what was hard and how I got past it · what I will learn next on my own._

## Status

Step 03 complete.
