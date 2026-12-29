-- 0012: transactional outbox for MCP Events (order.created, sales.threshold_reached).
-- Written inside the same transaction as the business change, then published
-- through the EVENT_DELIVERY queue so a slow subscriber never blocks a tool call.
DROP TABLE IF EXISTS event_outbox;
DROP SEQUENCE IF EXISTS event_outbox_seq_seq;
CREATE SEQUENCE IF NOT EXISTS event_outbox_seq;

CREATE TABLE IF NOT EXISTS event_outbox (
  seq BIGINT PRIMARY KEY DEFAULT nextval('event_outbox_seq'),
  org_id TEXT NOT NULL,
  event_id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL CHECK (name IN ('order.created', 'sales.threshold_reached')),
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  payload JSONB NOT NULL,
  delivered_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS event_outbox_org_seq ON event_outbox (org_id, seq);

ALTER TABLE event_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE event_outbox FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON event_outbox FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE, DELETE ON event_outbox TO stockroom_connector, stockroom_test;
GRANT USAGE, SELECT ON SEQUENCE event_outbox_seq TO stockroom_connector, stockroom_test;
