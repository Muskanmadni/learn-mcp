import type { Client } from "pg";
import { forTenant, query } from "./db.js";
import { withSpan } from "./observability.js";
import { tenantEnvelope, tenantKey, type TenantContext } from "./tenant.js";
import {
  DEFAULT_THRESHOLD,
  eventMessageSchema,
  type EventMessage,
  type EventName,
  type OrderCreatedPayload,
  type ThresholdPayload,
} from "./events-schema.js";

export interface OutboxRow {
  seq: string;
  event_id: string;
  name: EventName;
  occurred_at: Date | string;
  payload: Record<string, unknown>;
  delivered_at: Date | string | null;
}

/**
 * One source of truth: the company's sales_threshold in company_settings (the
 * same value get_company_settings shows), read through the same cache key so
 * get_company_settings and sales.threshold_reached can never disagree.
 */
export async function currentThreshold(env: Env, ctx: TenantContext): Promise<string> {
  const cached = (await env.SETTINGS.get(tenantKey(ctx, "settings"), "json")) as
    | { sales_threshold?: string | number }
    | null;
  if (cached?.sales_threshold !== undefined) return Number(cached.sales_threshold).toFixed(2);
  const rows = await query<{ sales_threshold: string }>(
    env,
    "SELECT sales_threshold::text FROM company_settings WHERE org_id=$1",
    [ctx.orgId],
    ctx
  );
  return Number(rows[0]?.sales_threshold ?? DEFAULT_THRESHOLD).toFixed(2);
}

/**
 * Transactional outbox: runs with the same `pg` client and transaction as
 * insertOrder, so a rolled-back order never leaves an event behind.
 */
export async function writeOrderEvents(
  client: Client,
  ctx: TenantContext,
  order: { orderId: string; total: string },
  customerName: string,
  orderDate: string,
  threshold: string
): Promise<void> {
  const orderPayload: OrderCreatedPayload = {
    orderId: order.orderId,
    total: order.total,
    customerName,
  };
  await client.query(
    `INSERT INTO event_outbox (org_id, event_id, name, payload)
     VALUES ($1,$2,'order.created',$3::jsonb)
     ON CONFLICT (event_id) DO NOTHING`,
    [ctx.orgId, `evt-${crypto.randomUUID()}`, JSON.stringify(orderPayload)]
  );

  const month = orderDate.slice(0, 7);
  const totals = await client.query<{ total: string }>(
    `SELECT ROUND(COALESCE(SUM(oi.quantity * oi.unit_price), 0), 2)::text AS total
     FROM orders o JOIN order_items oi ON oi.org_id=o.org_id AND oi.order_id=o.order_id
     WHERE o.org_id=$1 AND to_char(o.order_date, 'YYYY-MM')=$2`,
    [ctx.orgId, month]
  );
  const monthly = Number(totals.rows[0]?.total ?? "0");
  if (monthly >= Number(threshold)) {
    const existing = await client.query(
      `SELECT 1 FROM event_outbox
       WHERE org_id=$1 AND name='sales.threshold_reached' AND payload->>'month'=$2 LIMIT 1`,
      [ctx.orgId, month]
    );
    if ((existing.rowCount ?? 0) === 0) {
      const payload: ThresholdPayload = { month, total: monthly.toFixed(2), threshold };
      await client.query(
        `INSERT INTO event_outbox (org_id, event_id, name, payload)
         VALUES ($1,$2,'sales.threshold_reached',$3::jsonb)
         ON CONFLICT (event_id) DO NOTHING`,
        [ctx.orgId, `evt-${crypto.randomUUID()}`, JSON.stringify(payload)]
      );
    }
  }
}

/** Publishes undelivered outbox rows to the queue after commit. Idempotent by event_id. */
export async function publishOutbox(env: Env, ctx: TenantContext): Promise<number> {
  const rows = await query<OutboxRow>(
    env,
    `UPDATE event_outbox SET delivered_at = now()
     WHERE org_id=$1 AND delivered_at IS NULL
     RETURNING seq::text AS seq, event_id, name, occurred_at, payload, delivered_at`,
    [ctx.orgId],
    ctx
  );
  const envelope = tenantEnvelope(ctx);
  for (const row of rows) {
    const message: EventMessage = {
      eventId: row.event_id,
      name: row.name,
      occurredAt: new Date(row.occurred_at).toISOString(),
      orgId: ctx.orgId,
      payload: row.payload,
      tenant: envelope,
    };
    const parsed = eventMessageSchema.safeParse(message);
    if (!parsed.success) continue;
    try {
      await withSpan("queue.publish", { queue: "events", org: ctx.orgId, requestId: envelope.requestId }, () =>
        env.EVENT_DELIVERY.send(parsed.data)
      );
    } catch (error) {
      await query(
        env,
        "UPDATE event_outbox SET delivered_at=NULL WHERE org_id=$1 AND event_id=$2",
        [ctx.orgId, row.event_id],
        ctx
      );
      throw error;
    }
  }
  return rows.length;
}

/** Poll occurrences after an opaque cursor, scoped to the caller's company. */
export async function pollEvents(
  env: Env,
  ctx: TenantContext,
  name: EventName,
  cursor: number,
  limit = 25
): Promise<{
  events: Array<{ eventId: string; name: EventName; timestamp: string; data: Record<string, unknown>; cursor: string }>;
  cursor: string | null;
  nextPollMs: number;
  truncated: boolean;
}> {
  const rows = await query<OutboxRow>(
    env,
    `SELECT seq::text AS seq, event_id, name, occurred_at, payload, delivered_at
     FROM event_outbox WHERE org_id=$1 AND name=$2 AND seq > $3
     ORDER BY seq ASC LIMIT $4`,
    [ctx.orgId, name, cursor, limit + 1],
    ctx
  );
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const occurrences = page.map((row) => ({
    eventId: row.event_id,
    name: row.name,
    timestamp: new Date(row.occurred_at).toISOString(),
    data: row.payload,
    cursor: row.seq,
  }));
  const nextCursor = hasMore ? page[page.length - 1]!.seq : cursor > 0 ? String(cursor) : null;
  // If the client asks to start from now, the cursor is the current max sequence.
  if (!hasMore && occurrences.length === 0 && cursor === 0) {
    const max = await query<{ max_seq: string | null }>(
      env,
      "SELECT MAX(seq)::text AS max_seq FROM event_outbox WHERE org_id=$1",
      [ctx.orgId],
      ctx
    );
    return { events: [], cursor: max[0]?.max_seq ?? null, nextPollMs: 1000, truncated: false };
  }
  return { events: occurrences, cursor: nextCursor, nextPollMs: 1000, truncated: false };
}

/** Fallback for clients without the Events extension. */
export async function recentEvents(
  env: Env,
  ctx: TenantContext,
  limit: number,
  name?: EventName
): Promise<OutboxRow[]> {
  return query<OutboxRow>(
    env,
    `SELECT seq::text AS seq, event_id, name, occurred_at, payload, delivered_at
     FROM event_outbox WHERE org_id=$1 AND ($2::text IS NULL OR name=$2)
     ORDER BY seq DESC LIMIT $3`,
    [ctx.orgId, name ?? null, limit],
    ctx
  );
}

/** Used by tests and the outbox helper: one transaction, one company. */
export async function writeEventForTest(env: Env, ctx: TenantContext, name: EventName, payload: Record<string, unknown>) {
  return forTenant(env, ctx, async (client) => {
    const r = await client.query<{ seq: string; event_id: string }>(
      `INSERT INTO event_outbox (org_id, event_id, name, payload)
       VALUES ($1,$2,$3,$4::jsonb) RETURNING seq::text AS seq, event_id`,
      [ctx.orgId, `evt-${crypto.randomUUID()}`, name, JSON.stringify(payload)]
    );
    return r.rows[0]!;
  });
}
