Live MCP URL: https://learn-mcp-step-10.muskanmadni153.workers.dev/mcp

# Step 10 Notes: Skills over MCP

## What I Built

- **Worker:** `learn-mcp-step-10` — step 9 server plus the Skills over MCP extension. New D1 auth DB, settings KV and two Hyperdrive configs with caching off. The shared Neon project had hit its branch limit, so the shared tier reuses the step 09 branch; the enterprise project has its own `step-10` branch. Both got migration `0009_playbook.sql`.
- **`monthly-sales-review` skill** (`skill://monthly-sales-review/SKILL.md`): a shared playbook that tells the model to call `get_sales_summary` and `list_orders`, pick the Sales Chart or Orders Table widget, cite policy passages when relevant, write a short narrative, and never add numbers itself. No company data is in the shared skill.
- **`company-playbook` skill** (`skill://company-playbook/SKILL.md`): built from the signed-in company's Neon settings by `src/skills.ts` and served only to that company. Admin-written values (sales target, product terms, sign-off steps) are rendered as **quoted data under fixed headings**, never as instructions to the model.
- **Extension, not hand-written handlers:** `@modelcontextprotocol/server/ext/skills` (SDK v2) supplies `skills/list`, `skills/get` and skill file reads. We only decide which skills a caller sees and the cache scope. `cacheHint: { cacheScope: "private" }` keeps caller-specific lists and contents out of any shared cache.
- **Fresh approval on change:** the skill file digests come from `skillEntry`, so editing the playbook through `update_company_playbook` changes the digest and the client asks the user to approve the new content.
- **Admin tool:** `update_company_playbook` (admin/owner only, tight length limits) writes plain data to Neon. Members get a 403-style error. No tool takes a company or user id.
- **Tools vs skills:** tool descriptions keep what each tool does and its always-on rules (limits, units, confirmations); the multi-tool review procedure lives in the skill. A read-only `get_company_playbook` tool is the text fallback for clients that don't load the skill, so the same data stays reachable. Clients without the extension still get fully usable tools and text answers.

## Support status

Skills over MCP (`io.modelcontextprotocol/skills`) is a **Beta** extension. Check the [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix) for current status: Claude public beta was announced 24 Nov 2026 (on by default on Pro/Max/Ultra, admin-enabled on Team); ChatGPT has partial support. Where a client doesn't show skills, the rest of the server still works and the MCP Inspector can call `skills/list`, `skills/get` and read skill files directly.

## Verification

- `npm run typecheck`: passed, 0 errors.
- `npm test`: 10/10 — two companies each get the shared skill plus **only their own** playbook; shared content is identical; a settings change changes the playbook digest; inherited tenancy, retrieval and widget checks pass. `query-check`, `check-tools` and `check-widgets` all pass.
- Deployment shows `SETTINGS`, `AUTH_DB`, both Hyperdrive configs and `AI` bindings.

## Prompts to try in Claude and ChatGPT (two different companies)

1. "Prepare my monthly sales review." → should load `monthly-sales-review` and use the sales tools/widgets.
2. "What are our company's product terms and sign-off steps?" → should load `company-playbook` and show **only that company's** values.
3. "Update our sales target to 50000, product terms Net 30, sign-off by the manager." → admin allowed; member refused with 403.
4. "Do you see the other company's playbook?" → no; only the signed-in company's skill is listed or served.

A client that supports the extension asks the user to **approve the skill** before loading it, and asks again when the digest changes after an admin edit.

## Screenshots

- `claude.png` / `claude (1).png` — company playbook in use: Net 30 and sign-off by manager, attributed to the company's admin.
- `claude-test-01.png` — monthly sales review with the Sales Chart widget from `get_sales_summary` and `list_orders`.
- `claude_mcp_step10.png` — the step 10 MCP connector connected in Claude.

## Project defence

Link: _(unlisted YouTube / Loom / shared Drive link, max 5 minutes)_

- [ ] It works in Claude or ChatGPT
- [ ] One tool end to end: `update_company_playbook` → Neon → rebuilt skill digest
- [ ] One tenant-isolation decision: per-company skill list/content with `cacheScope: private`
- [ ] One change you made

## Status

Step 10 complete.
