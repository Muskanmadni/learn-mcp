Live MCP URL: https://learn-mcp-step-09.muskanmadni153.workers.dev/mcp

# Step 09 Notes: Generative UI with MCP Apps

## What I Built

- **Worker:** `learn-mcp-step-09` with its own Neon branches (`step-09`; a `step-09-dev` branch could not be created because the project hit its branch limit, so migrations were verified on `step-09` itself), D1 auth DB, settings KV, shared + enterprise Hyperdrive configs and the `AI` binding. All step 1–8 tools and the pgvector retrieval remain.
- **Three React widgets**, bundled into self-contained `ui://` resources:
  - `ui://widgets/orders-table.html` — a paged orders table linked to `list_orders`; **Next page** calls `app.callServerTool({ name: "list_orders", arguments: { cursor, limit: 10 } })` through the host, so it runs as the signed-in user with the server's checks.
  - `ui://widgets/sales-chart.html` — a small bar chart linked to `get_sales_summary` (month / product / customer).
  - `ui://widgets/order-form.html` — a form linked to `create_order`; submitting calls the tool through the host, never with a token or company id from the page.
- **Build:** `npm run build:widgets` uses esbuild to bundle React, ext-apps and CSS into one HTML file per widget (about 0.55 MB each, minified). No CDN, no remote script, no `window.openai` or other client-specific API. `deploy` always builds widgets first.
- **UI styling:** rounded card panels, accent headers, hover rows, gradient chart bars, focus-visible form fields and light/dark host-theme variables; still small, fixed screens.
- **Portability:** only standard `@modelcontextprotocol/ext-apps` APIs (`App`, `registerAppTool`, `registerAppResource`, `RESOURCE_MIME_TYPE`). The widget reads `app.getHostContext().theme` and reacts to `onhostcontextchanged`; CSS uses host variables with light/dark fallbacks. Untrusted text is rendered by React as text, never as HTML. Every tool still returns a short text summary and `structuredContent`, so clients without MCP Apps get a useful answer.
- **Tenant isolation:** widgets never receive a company or user id; tool calls from a widget go through the host as the signed-in user and are re-checked by the server's existing tenant transaction and role checks.

## Verification

- `npm run typecheck`: passed, 0 errors.
- `npm test`: 8/8 inherited tests passed; `query-check` (19 SQL strings), `check-tools` (no org/user id input) and `check-widgets` (three self-contained bundles, each linked to a tool) all passed.
- Migrations applied to the step 09 shared and enterprise databases. Deploy output shows `SETTINGS`, `AUTH_DB`, both Hyperdrive configs and `AI` bindings.

## Prompts that should pick each widget

1. **"Show my orders in a table, 10 at a time."** → `list_orders` + Orders Table widget; then press **Next page**.
2. **"Chart our revenue by month."** → `get_sales_summary` + Sales Chart widget.
3. **"Record a new order for Karachi Foods, two Widget A."** → `create_order` + Order Form widget (fill/submit; server validates customer and product).
4. **"Explain the sales schema."** → plain text tool, no widget — confirms the model still chooses text when a screen doesn't help.

## Testing checklist for Claude and ChatGPT

- [ ] Widget renders inline (table, chart, form) in claude.ai and Claude Desktop.
- [ ] Widget renders in ChatGPT connected as a custom MCP server.
- [ ] Light and dark host themes match the surrounding chat.
- [ ] A widget tool call (Next page / form submit) succeeds as the signed-in user.
- [ ] A member attempting the admin form action gets a clear refusal.
- [ ] A client without MCP Apps still shows the text summary.

## Screenshots

- `claude.png` — React widget rendering in Claude (orders table / chart / form).
- `claude (2).png` — a second widget or widget state in Claude.
- `claude_mcp.png` — the step 09 MCP connector and its tools in Claude.

## Reflection

_What I learned · what was hard and how I got past it · what I will learn next on my own._

## Status

Step 09 complete.
