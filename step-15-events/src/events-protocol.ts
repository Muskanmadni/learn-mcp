import { z } from "zod";
import { companyEventsStub } from "./company-events.js";
import { pollEvents } from "./event-outbox.js";
import {
  EVENTS_EXTENSION,
  EVENT_TYPES,
  eventNameSchema,
  isSafeWebhookUrl,
  type EventName,
} from "./events-schema.js";
import type { TenantContext } from "./tenant.js";
import { checkWriteLimit, rateLimitError, userStateStub } from "./user-state.js";

interface RpcRequest {
  jsonrpc: "2.0";
  id?: string | number;
  method: string;
  params?: Record<string, unknown>;
}

function ok(id: RpcRequest["id"], result: Record<string, unknown>): Response {
  return Response.json({ jsonrpc: "2.0", id: id ?? null, result });
}

function err(id: RpcRequest["id"], code: number, message: string): Response {
  return Response.json({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
}

const subscribeParams = z.object({
  name: eventNameSchema,
  delivery: z.union([
    z.object({ mode: z.literal("poll") }),
    z.object({ mode: z.literal("webhook"), url: z.string().trim().url().max(500) }),
  ]),
});

const pollParams = z.object({
  name: eventNameSchema,
  cursor: z.string().nullable().optional(),
  maxAgeMs: z.number().int().min(0).optional(),
});

async function dispatch(req: RpcRequest, tenant: TenantContext, env: Env): Promise<Response | undefined> {
  switch (req.method) {
    case "events/list": {
      return ok(req.id, {
        events: EVENT_TYPES.map((type) => ({
          name: type.name,
          description: type.description,
          inputSchema: z.toJSONSchema(type.inputSchema),
          payloadSchema: z.toJSONSchema(type.payloadSchema),
          delivery: type.delivery,
        })),
      });
    }

    case "events/poll": {
      const parsed = pollParams.safeParse(req.params ?? {});
      if (!parsed.success) return err(req.id, -32602, parsed.error.issues[0]?.message ?? "Invalid params.");
      const cursor = parsed.data.cursor ? Number(parsed.data.cursor) : 0;
      if (!Number.isInteger(cursor) || cursor < 0) return err(req.id, -32602, "Invalid cursor.");
      const result = await pollEvents(env, tenant, parsed.data.name as EventName, cursor);
      return ok(req.id, result);
    }

    case "events/subscribe": {
      const parsed = subscribeParams.safeParse(req.params ?? {});
      if (!parsed.success) return err(req.id, -32602, parsed.error.issues[0]?.message ?? "Invalid params.");
      const limit = await checkWriteLimit(env, tenant.orgId, tenant.userId);
      if (!limit.allowed) return err(req.id, -32000, rateLimitError(limit.retryAfterMs, limit.windowMin).content[0]!.text);
      const { name, delivery } = parsed.data;
      if (delivery.mode === "webhook" && !isSafeWebhookUrl(delivery.url)) {
        return err(req.id, -32602, "Webhook URL refused: use a public https URL (no localhost, private or link-local IP).");
      }
      const subscriptionId = `sub-${crypto.randomUUID()}`;
      const expiresAt = Date.now() + 24 * 60 * 60 * 1000;
      await userStateStub(env, tenant.orgId, tenant.userId).saveSubscription({
        subscriptionId,
        name,
        mode: delivery.mode,
        webhookUrl: delivery.mode === "webhook" ? delivery.url : undefined,
        webhookSecret: delivery.mode === "webhook" ? crypto.randomUUID().replace(/-/g, "") : undefined,
        cursor: 0,
        expiresAt,
        createdAt: Date.now(),
      });
      await companyEventsStub(env, tenant.orgId).addSubscriber(tenant.userId);
      return ok(req.id, { subscriptionId, expiresAt: new Date(expiresAt).toISOString(), delivery });
    }

    case "events/unsubscribe": {
      const subscriptionId = String(req.params?.subscriptionId ?? "");
      const user = userStateStub(env, tenant.orgId, tenant.userId);
      await user.removeSubscription(subscriptionId);
      if ((await user.listSubscriptions()).length === 0) {
        await companyEventsStub(env, tenant.orgId).removeSubscriber(tenant.userId);
      }
      return ok(req.id, {});
    }

    default:
      return undefined;
  }
}

/**
 * HTTP-level handler for the Events extension. The installed MCP SDK v2 has no
 * runtime for the 2026 Events wire vocabulary, so this serves events/* and
 * advertises both Events and Tasks in server/discover.
 */
export async function handleEventsRpc(
  request: Request,
  bodyText: string,
  tenant: TenantContext,
  env: Env,
  passthrough?: (bodyText: string) => Promise<Response>
): Promise<Response | null> {
  if (request.method !== "POST") return null;
  let parsed: RpcRequest;
  try {
    parsed = JSON.parse(bodyText) as RpcRequest;
  } catch {
    return null;
  }
  if (!parsed || parsed.jsonrpc !== "2.0" || typeof parsed.method !== "string") return null;

  if (parsed.method === "server/discover") {
    if (!passthrough) return null;
    const response = await passthrough(bodyText);
    const body = (await response.json()) as {
      jsonrpc: "2.0";
      id?: string | number;
      result?: Record<string, unknown>;
    };
    if (!body.result) return response;
    const capabilities = (body.result.capabilities ?? {}) as Record<string, unknown>;
    const extensions = (capabilities.extensions ?? {}) as Record<string, unknown>;
    extensions[EVENTS_EXTENSION] = { listChanged: true };
    extensions["io.modelcontextprotocol/tasks"] = {};
    capabilities.extensions = extensions;
    body.result.capabilities = capabilities;
    return Response.json(body);
  }

  if (!parsed.method.startsWith("events/")) return null;
  return (await dispatch(parsed, tenant, env)) ?? null;
}
