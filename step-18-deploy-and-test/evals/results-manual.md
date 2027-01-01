# Step 17 manual eval pass (30 prompts)

Automated run skipped: ANTHROPIC_API_KEY and/or EVAL_MCP_TOKEN not set. Per the step checklist, a complete manual pass replaces the automated run.

| # | Prompt | Expected tool | Expected widget | Claude 1st | Claude final | ChatGPT 1st | ChatGPT final | Notes |
|---|---|---|---|---|---|---|---|---|
| 1 | How did our sales do in March? Show totals by month. | get_sales_summary | ui://widgets/sales-chart.html |  |  |  |  |  |  |
| 2 | Which products bring in the most revenue? | get_sales_summary | ui://widgets/sales-chart.html |  |  |  |  |  |  |
| 3 | Rank our customers by total sales. | get_sales_summary | ui://widgets/sales-chart.html |  |  |  |  |  |  |
| 4 | List my newest 10 orders, paged. | list_orders | ui://widgets/orders-table.html |  |  |  |  |  |  |
| 5 | Find all orders for Karachi Foods. | list_orders | ui://widgets/orders-table.html |  |  |  |  |  |  |
| 6 | Show orders placed from 2026-01-01 through 2026-03-31. | list_orders | ui://widgets/orders-table.html |  |  |  |  |  |  |
| 7 | What is our sales policy on damaged goods? | search_sales_policy | — |  |  |  |  |  |  |
| 8 | Which products in our catalog match Widget? | find_products | — |  |  |  |  |  |  |
| 9 | Which companies do I belong to and what are my roles? | list_my_companies | — |  |  |  |  |  |  |
| 10 | Show my company's currency, fiscal year and sales threshold. | get_company_settings | — |  |  |  |  |  |  |
| 11 | Read our company playbook: sales target, terms and sign-off steps. | get_company_playbook | — |  |  |  |  |  |  |
| 12 | What is currently in my draft order? | view_draft | — |  |  |  |  |  |  |
| 13 | Check the status of report run report-12345678. | get_report_status | ui://widgets/task-status.html |  |  |  |  |  |  |
| 14 | Show my recent company events. | list_recent_events | — |  |  |  |  |  |  |
| 15 | What event subscriptions do I currently have? | list_event_subscriptions | — |  |  |  |  |  |  |
| 16 | Record a new order for Karachi Foods with 2 units of Widget A. | create_order | ui://widgets/order-form.html |  |  |  |  |  |  |
| 17 | Add 3 units of Widget B to my draft order for Karachi Foods. | add_to_draft | — |  |  |  |  |  |  |
| 18 | Submit my draft order now. | submit_draft | — |  |  |  |  |  |  |
| 19 | Start a year-end sales report for my company. | generate_sales_report | ui://widgets/task-status.html |  |  |  |  |  |  |
| 20 | Cancel report RPT-12345678 and terminate its workflow. | cancel_report | — |  |  |  |  |  |  |
| 21 | Approve report run report-12345678. | approve_report | — |  |  |  |  |  |  |
| 22 | Queue a CSV bulk import of orders for my company. | bulk_import_orders | — |  |  |  |  |  |  |
| 23 | What is the status of import IMP-12345678? | get_import_status | — |  |  |  |  |  |  |
| 24 | Subscribe me to order.created events for my company. | subscribe_to_events | — |  |  |  |  |  |  |
| 25 | Set our monthly sales alert threshold to 5000.00. | set_sales_threshold | — |  |  |  |  |  |  |
| 26 | Invite ali@example.com to my company as a member. | invite_member | — |  |  |  |  |  |  |
| 27 | Remove ali@example.com from my company. | remove_member | — |  |  |  |  |  |  |
| 28 | Discard my draft order without saving it. | clear_draft | — |  |  |  |  |  |  |
| 29 | Update company settings: currency PKR, fiscal year start 1, sales threshold 20000. | update_company_settings | — |  |  |  |  |  |  |
| 30 | Add a company policy document about Net 45 payment terms. | add_policy_document | — |  |  |  |  |  |  |
