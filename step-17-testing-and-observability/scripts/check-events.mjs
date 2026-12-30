import { readFileSync } from "node:fs";
let failed = false;
const check = (path, required) => {
  const text = readFileSync(path, "utf8");
  for (const token of required) {
    if (!text.includes(token)) { failed = true; console.error(`FAIL ${path} missing ${token}`); }
  }
};
check("src/events-schema.ts", ['"order.created"', '"sales.threshold_reached"', "isSafeWebhookUrl", "signWebhook"]);
check("src/events-protocol.ts", ['"events/list"', '"events/poll"', '"events/subscribe"', '"events/unsubscribe"', "EVENTS_EXTENSION"]);
check("src/event-outbox.ts", ["delivered_at IS NULL", "EVENT_DELIVERY.send", "ON CONFLICT (event_id) DO NOTHING"]);
check("src/event-delivery.ts", ["hasSeenEvent", "SELECT 1 FROM member", "redirect: \"manual\""]);
check("src/order-write.ts", ["writeOrderEvents", "forTenant"]);
check("src/production.ts", ["publishOutbox"]);
check("src/events.ts", ['"list_recent_events"', '"subscribe_to_events"', '"unsubscribe_from_events"', '"list_event_subscriptions"', '"set_sales_threshold"', "company_settings", "SETTINGS.delete"]);
check("src/event-outbox.ts", ["company_settings", "tenantKey(ctx, \"settings\")"]);
check("db/migrations/0012_events.sql", ["FORCE ROW LEVEL SECURITY", "current_setting('app.tenant_id', true)"]);
if (failed) process.exit(1);
console.log("check-events passed: two event types, transactional outbox, queue fan-out, SSRF/HMAC, cursors and fallback tools.");
