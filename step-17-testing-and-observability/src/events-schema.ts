import { z } from "zod";
import { tenantEnvelopeSchema } from "./import-authority.js";

export const EVENTS_EXTENSION = "io.modelcontextprotocol/events";

/** Small, actionable payloads: IDs and totals only, never full records or PII. */
export const orderCreatedPayloadSchema = z.object({
  orderId: z.string().min(1).max(40),
  total: z.string().min(1).max(30),
  customerName: z.string().min(1).max(120),
});
export type OrderCreatedPayload = z.infer<typeof orderCreatedPayloadSchema>;

export const thresholdPayloadSchema = z.object({
  month: z.string().regex(/^\d{4}-\d{2}$/),
  total: z.string().min(1).max(30),
  threshold: z.string().min(1).max(30),
});
export type ThresholdPayload = z.infer<typeof thresholdPayloadSchema>;

export const eventNameSchema = z.enum(["order.created", "sales.threshold_reached"]);
export type EventName = z.infer<typeof eventNameSchema>;

export const eventMessageSchema = z.object({
  eventId: z.string().min(1).max(120),
  name: eventNameSchema,
  occurredAt: z.string(),
  orgId: z.string().min(1),
  payload: z.record(z.string(), z.unknown()),
  tenant: tenantEnvelopeSchema,
});
export type EventMessage = z.infer<typeof eventMessageSchema>;

export const EVENT_TYPES = [
  {
    name: "order.created",
    description: "A new order was committed for the company. Small payload with the order ID, total and customer name.",
    inputSchema: z.object({}),
    payloadSchema: orderCreatedPayloadSchema,
    delivery: ["poll", "webhook"],
  },
  {
    name: "sales.threshold_reached",
    description: "Monthly sales crossed the company's configured threshold for the first time that month.",
    inputSchema: z.object({}),
    payloadSchema: thresholdPayloadSchema,
    delivery: ["poll", "webhook"],
  },
] as const;

/** Matches the default in company_settings (get_company_settings). */
export const DEFAULT_THRESHOLD = "10000.00";

/** Reject private, loopback and link-local hosts so webhooks cannot be used for SSRF. */
export function isSafeWebhookUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  const host = url.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    return false;
  }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    const [a, b] = host.split(".").map(Number);
    if (a === 10 || a === 127 || a === 0 || a === 169 && b === 254 || a === 172 && b >= 16 && b <= 31 || a === 192 && b === 168 || a === 100 && b >= 64 && b <= 127) {
      return false;
    }
  }
  if (host === "::1" || host.startsWith("[::1]") || host.startsWith("[fc") || host.startsWith("[fd") || host.startsWith("[fe80")) {
    return false;
  }
  return true;
}

/** Standard Webhooks HMAC signature over `${id}.${timestamp}.${body}`. */
export async function signWebhook(secret: string, id: string, timestamp: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${timestamp}.${body}`));
  const hex = [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `v1,${btoa(hex)}`;
}
