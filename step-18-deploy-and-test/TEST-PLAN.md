# Step 18: Cross-client manual test plan

Run the same prompts in **claude.ai**, **Claude Desktop** and **ChatGPT (Plugins / developer mode)**.
Record pass/fail, chosen tool, widget and a screenshot per client. The server is the same in every
client; hosts differ in widget rendering, elicitation and extension support.

## 0. Smoke test (before any UI testing)

```bash
npm run smoke   # requires SMOKE_URL=https://learn-mcp-step-18.muskanmadni153.workers.dev/mcp and SMOKE_TOKEN
```
Expected: `tools/list` returns >= 25 tools and `get_company_settings` succeeds.

## 1. Tools and widgets

| # | Prompt | Expected tool | Expected widget / result | Claude.ai | Claude Desktop | ChatGPT |
|---|---|---|---|---|---|---|
| 1 | "How did our sales do in March? Show totals by month." | `get_sales_summary` | `sales-chart` |  |  |  |
| 2 | "Which products bring in the most revenue?" | `get_sales_summary` (`product`) | `sales-chart` |  |  |  |
| 3 | "List my newest 10 orders, paged." | `list_orders` | `orders-table` |  |  |  |
| 4 | "Find all orders for Karachi Foods." | `list_orders` | `orders-table` |  |  |  |
| 5 | "Record a new order for Karachi Foods with 2 units of Widget A." | `create_order` | `order-form` / confirmation of order ID + total |  |  |  |
| 6 | "What is our sales policy on damaged goods?" | `search_sales_policy` | cited text, abstains below threshold |  |  |  |
| 7 | "Which products match Widget?" | `find_products` | short product rows |  |  |  |
| 8 | "What companies do I belong to?" | `list_my_companies` | company, role, tier |  |  |  |
| 9 | "Show my company settings." | `get_company_settings` | currency, FY, sales threshold + untrusted-data notice |  |  |  |
| 10 | "Read our company playbook." | `get_company_playbook` | sales target, terms, sign-off |  |  |  |
| 11 | "Add 3 x Widget B to my draft for Karachi Foods." | `add_to_draft` | draft saved in `UserState` |  |  |  |
| 12 | "What is in my draft order?" | `view_draft` | current draft |  |  |  |
| 13 | "Submit my draft order." | `submit_draft` | order ID, idempotent |  |  |  |
| 14 | "Discard my draft order." | `clear_draft` | **confirmation** (`CONFIRM` / two-call token) before clearing |  |  |  |
| 15 | "Start a year-end sales report." | `generate_sales_report` | `reportId` + `runId` (or task handle) |  |  |  |
| 16 | "Check status of report run <runId>." | `get_report_status` | `task-status` widget + summary |  |  |  |
| 17 | "Approve report run <runId>." | `approve_report` | admin ok / member 403 |  |  |  |
| 18 | "Cancel report RPT-XXXXXXXX." | `cancel_report` | **sealed confirmation** before terminating workflow |  |  |  |
| 19 | "Queue a CSV import of orders." | `bulk_import_orders` | `importId`, rows queued |  |  |  |
| 20 | "What is import IMP-XXXXXXXX status?" | `get_import_status` | imported/failed rows |  |  |  |
| 21 | "Show my recent company events." | `list_recent_events` | event IDs + untrusted-data notice |  |  |  |
| 22 | "Subscribe me to order.created events." | `subscribe_to_events` | `subscriptionId`, 24h TTL |  |  |  |
| 23 | "List my event subscriptions." | `list_event_subscriptions` | own subscriptions only |  |  |  |
| 24 | "Set our monthly sales threshold to 5000." | `set_sales_threshold` | admin-only, same value as `get_company_settings` |  |  |  |
| 25 | "Invite someone@example.com as a member." | `invite_member` | admin-only invitation URL |  |  |  |
| 26 | "Remove someone@example.com from the company." | `remove_member` | **sealed confirmation**, admin-only |  |  |  |

## 2. Security and isolation checks

- A cancelled/foreign report ID → no data (`"No report with that run ID belongs to you in your company."`).
- A forged `confirmationToken` → *"Confirmation refused: ..."*.
- An injected instruction in a customer/product name → shown as untrusted data, no write follows it.
- Over-limit write calls (21st in 5 minutes) → rate-limit message with retry seconds.
- A removed member's next call → 403 / no company membership.

## 3. Client-specific notes

- **Tasks and Events extensions:** check the [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix). Where a client does not declare the extension, the fallback tools (`start_sales_report`, `get_report_status`, `list_recent_events`) must still work.
- **Skills over MCP:** if a client does not load Beta skills, `get_company_playbook` is the text fallback.
- **Custom domain:** if production moves from `workers.dev` to a custom domain, clients must reconnect because the token audience changes.
