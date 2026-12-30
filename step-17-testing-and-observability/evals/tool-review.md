# Step 17: whole-tool-set review

Reviewing the tool set as a whole (not one tool at a time), these groups overlap or
can be confused by a model. No changes were applied in this step — each proposal
is for the learner to decide.

| Overlapping group | What can go wrong | Proposal (decide) |
|---|---|---|
| `generate_sales_report`, `start_sales_report`, `get_report_status`, `approve_report`, `cancel_report` | Two start tools sound identical; "what's new with my report?" could mean `get_report_status` or `list_recent_events` | Keep `generate_sales_report` as the task-capable entry point and `start_sales_report` explicitly named `start_sales_report_fallback` so the model only picks it for clients without Tasks |
| `list_recent_events` vs `events/poll` vs `get_import_status` vs `get_report_status` | "Did anything happen?" can map to events, an import or a report | Keep `list_recent_events` as the single business-event fallback; document in tool descriptions that `get_import_status` and `get_report_status` are for a known ID only |
| `get_sales_summary` vs `list_orders` | "How did we do in March?" must pick the summary, not a paged order list | Keep distinct descriptions (totals vs individual rows); verified by eval cases 1–6 |
| `get_company_settings` vs `get_company_playbook` vs `set_sales_threshold` | Three places mention a threshold/target; step 16 unified `sales_threshold` into `company_settings` | Keep one source of truth; `set_sales_threshold` description states it updates the same value `get_company_settings` shows |
| `add_to_draft` / `view_draft` / `submit_draft` / `clear_draft` vs `create_order` | "Order 2 of Widget A" could be a direct order or a draft line | Keep `create_order` for immediate orders and draft tools for multi-step assembly; confirmation guards `clear_draft` |
| `subscribe_to_events` / `list_event_subscriptions` / `unsubscribe_from_events` vs `events/subscribe` | Same concept over tool and extension protocol | Tools are the fallback for clients without Events; extension methods are used by Events-capable clients |
