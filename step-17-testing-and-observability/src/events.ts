import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { companyEventsStub } from "./company-events.js";
import { query } from "./db.js";
import { recentEvents } from "./event-outbox.js";
import { isSafeWebhookUrl, type EventName } from "./events-schema.js";
import { tenantKey, type TenantContext } from "./tenant.js";
import { checkWriteLimit, rateLimitError, userStateStub } from "./user-state.js";

const eventType = z
  .enum(["order.created", "sales.threshold_reached"])
  .describe("The event type to subscribe to.");

/** Plain tools so Claude and ChatGPT can use events even without the extension. */
export function registerEventTools(server: McpServer, env: Env, ctx: TenantContext): void {
  server.registerTool(
    "list_recent_events",
    {
      title: "List Recent Events",
      description:
        "Fallback for clients without the Events extension: list recent business events for your company (order.created and sales.threshold_reached). Payloads are small and carry IDs, not full personal records.",
      inputSchema: z.object({
        limit: z.number().int().min(1).max(50).default(20).describe("Maximum events to return, 1-50."),
        eventType: eventType.optional().describe("Filter to one event type."),
      }),
      annotations: {
        title: "List Recent Events",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ limit, eventType: name }) => {
      const rows = await recentEvents(env, ctx, limit, name as EventName | undefined);
      const events = rows.map((row) => ({
        eventId: row.event_id,
        name: row.name,
        timestamp: new Date(row.occurred_at).toISOString(),
        data: row.payload,
      }));
      const lines = events.map((e) => `${e.eventId} | ${e.name} | ${e.timestamp} | ${JSON.stringify(e.data)}`);
      return {
        content: [
          {
            type: "text" as const,
            text: lines.length ? lines.join("\n") : "No recent events for your company.",
          },
        ],
        structuredContent: { events, count: events.length },
      };
    }
  );

  server.registerTool(
    "subscribe_to_events",
    {
      title: "Subscribe to Company Events",
      description:
        "Subscribe the signed-in user to one event type for their company. Without webhookUrl the client receives events by polling; with an https webhookUrl the server POSTs HMAC-signed events through a queue. Subscriptions live in the user's Durable Object and expire after 24 hours.",
      inputSchema: z.object({
        eventType,
        webhookUrl: z
          .string()
          .trim()
          .url()
          .max(500)
          .optional()
          .describe("Optional https callback URL for webhook delivery (public host only)."),
      }),
      annotations: {
        title: "Subscribe to Company Events",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ eventType: name, webhookUrl }) => {
      const limit = await checkWriteLimit(env, ctx.orgId, ctx.userId);
      if (!limit.allowed) return rateLimitError(limit.retryAfterMs, limit.windowMin);
      if (webhookUrl && !isSafeWebhookUrl(webhookUrl)) {
        return {
          isError: true as const,
          content: [
            {
              type: "text" as const,
              text: "Webhook URL refused: use a public https URL (no localhost, private or link-local IP, no redirects).",
            },
          ],
        };
      }
      const subscriptionId = `sub-${crypto.randomUUID()}`;
      const user = userStateStub(env, ctx.orgId, ctx.userId);
      await user.saveSubscription({
        subscriptionId,
        name: name as EventName,
        mode: webhookUrl ? "webhook" : "poll",
        webhookUrl,
        webhookSecret: webhookUrl ? crypto.randomUUID().replace(/-/g, "") : undefined,
        cursor: 0,
        expiresAt: Date.now() + 24 * 60 * 60 * 1000,
        createdAt: Date.now(),
      });
      await companyEventsStub(env, ctx.orgId).addSubscriber(ctx.userId);
      return {
        content: [
          {
            type: "text" as const,
            text: `Subscribed ${subscriptionId} to ${name} (${webhookUrl ? "webhook" : "poll"}) for your company. It expires in 24 hours.`,
          },
        ],
        structuredContent: { subscriptionId, eventType: name, mode: webhookUrl ? "webhook" : "poll" },
      };
    }
  );

  server.registerTool(
    "unsubscribe_from_events",
    {
      title: "Unsubscribe from Events",
      description: "Remove one of your event subscriptions by its subscription ID.",
      inputSchema: z.object({
        subscriptionId: z.string().trim().min(4).max(80).describe("The subscription ID to remove."),
        confirmationToken: z.string().trim().max(500).optional().describe("Sealed confirmation token from the first call, for clients without elicitation."),
      }),
      annotations: {
        title: "Unsubscribe from Events",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ subscriptionId }) => {
      const limit = await checkWriteLimit(env, ctx.orgId, ctx.userId);
      if (!limit.allowed) return rateLimitError(limit.retryAfterMs, limit.windowMin);
      const user = userStateStub(env, ctx.orgId, ctx.userId);
      const removed = await user.removeSubscription(subscriptionId);
      if (!removed) {
        const subs = await user.listSubscriptions();
        if (subs.length === 0) await companyEventsStub(env, ctx.orgId).removeSubscriber(ctx.userId);
      }
      return {
        content: [
          {
            type: "text" as const,
            text: removed ? `Removed subscription ${subscriptionId}.` : `No subscription with ID ${subscriptionId} for you.`,
          },
        ],
        structuredContent: { subscriptionId, removed },
      };
    }
  );

  server.registerTool(
    "list_event_subscriptions",
    {
      title: "List My Event Subscriptions",
      description: "List your own event subscriptions (never another user's or another company's).",
      inputSchema: z.object({}),
      annotations: {
        title: "List My Event Subscriptions",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const subs = await userStateStub(env, ctx.orgId, ctx.userId).listSubscriptions();
      const safe = subs.map((s) => ({
        subscriptionId: s.subscriptionId,
        eventType: s.name,
        mode: s.mode,
        expiresAt: s.expiresAt ? new Date(s.expiresAt).toISOString() : null,
      }));
      return {
        content: [
          { type: "text" as const, text: safe.length ? JSON.stringify(safe) : "You have no event subscriptions." },
        ],
        structuredContent: { subscriptions: safe },
      };
    }
  );

  server.registerTool(
    "set_sales_threshold",
    {
      title: "Set Monthly Sales Alert Threshold",
      description:
        "Admin only. Set your company's sales threshold (the same value get_company_settings shows, default 10000.00). Monthly sales crossing this value emit sales.threshold_reached once that month.",
      inputSchema: z.object({
        amount: z.string().trim().regex(/^\d+(\.\d{1,2})?$/, "Use a positive amount like 2500.00."),
      }),
      annotations: {
        title: "Set Monthly Sales Alert Threshold",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ amount }) => {
      if (ctx.role !== "admin" && ctx.role !== "owner") {
        return {
          isError: true as const,
          content: [{ type: "text" as const, text: `403 Forbidden: your role is "${ctx.role}". Only an admin or owner can change the sales threshold.` }],
        };
      }
      const limit = await checkWriteLimit(env, ctx.orgId, ctx.userId);
      if (!limit.allowed) return rateLimitError(limit.retryAfterMs, limit.windowMin);
      const value = Number(amount).toFixed(2);
      await query(
        env,
        `INSERT INTO company_settings (org_id, currency, fiscal_year_start, sales_threshold)
         VALUES ($1,'USD',1,$2)
         ON CONFLICT (org_id) DO UPDATE SET sales_threshold=EXCLUDED.sales_threshold, updated_at=now()`,
        [ctx.orgId, value],
        ctx
      );
      await env.SETTINGS.delete(tenantKey(ctx, "settings"));
      return {
        content: [{ type: "text" as const, text: `Monthly sales threshold for your company set to ${value} (same value shown in get_company_settings).` }],
        structuredContent: { threshold: value, source: "company_settings.sales_threshold" },
      };
    }
  );
}
