import { companyEventsStub } from "./company-events.js";
import { logStructured } from "./observability.js";
import { isSafeWebhookUrl, signWebhook, type EventMessage } from "./events-schema.js";
import { userStateStub, type EventSubscription } from "./user-state.js";

export class WebhookDeliveryError extends Error {
  constructor(message: string, readonly permanent = false) {
    super(message);
  }
}

/**
 * Delivers one queue event to webhook subscribers in the same company only.
 * Membership is re-checked in D1 right before each delivery, so a removed user
 * is dropped even if the event was queued while they were still a member.
 */
export async function processEventMessage(env: Env, message: EventMessage): Promise<void> {
  if (message.orgId !== message.tenant.orgId) {
    throw new WebhookDeliveryError("Event orgId and tenant envelope disagree.", true);
  }
  logStructured("queue.consumer", {
    queue: "events",
    org: message.tenant.orgId,
    requestId: message.tenant.requestId,
  });
  const company = companyEventsStub(env, message.orgId);
  const userIds = await company.subscribers();

  for (const userId of userIds) {
    const member = await env.AUTH_DB.prepare(
      "SELECT 1 FROM member WHERE organizationId=? AND userId=?"
    )
      .bind(message.orgId, userId)
      .first();
    if (!member) {
      await company.removeSubscriber(userId);
      continue;
    }
    const user = userStateStub(env, message.orgId, userId);
    const subscriptions = await user.listSubscriptions();
    let stillSubscribed = false;
    for (const sub of subscriptions) {
      if (sub.name !== message.name || sub.mode !== "webhook" || !sub.webhookUrl || !sub.webhookSecret) {
        if (sub.name === message.name) stillSubscribed = true;
        continue;
      }
      if (sub.expiresAt && sub.expiresAt < Date.now()) {
        await user.removeSubscription(sub.subscriptionId);
        continue;
      }
      stillSubscribed = true;
      // Bounded seen-event set: a queue retry or duplicate delivery sends once.
      if (await user.hasSeenEvent(message.eventId)) continue;
      await deliverWebhook(sub, message);
      await user.markEventSeen(message.eventId);
    }
    if (!stillSubscribed) await company.removeSubscriber(userId);
  }
}

async function deliverWebhook(sub: EventSubscription, message: EventMessage): Promise<void> {
  if (!sub.webhookUrl || !isSafeWebhookUrl(sub.webhookUrl)) {
    throw new WebhookDeliveryError("Refusing unsafe webhook URL.", true);
  }
  const body = JSON.stringify({
    eventId: message.eventId,
    name: message.name,
    timestamp: message.occurredAt,
    data: message.payload,
    tenant: { orgId: message.tenant.orgId, userId: message.tenant.userId, requestId: message.tenant.requestId },
  });
  const id = `msg_${message.eventId}`;
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = await signWebhook(sub.webhookSecret!, id, timestamp, body);
  const response = await fetch(sub.webhookUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "webhook-id": id,
      "webhook-timestamp": timestamp,
      "webhook-signature": signature,
    },
    body,
    redirect: "manual", // never follow a redirect to an internal address
  });
  if (response.status >= 200 && response.status < 300) return;
  if (response.status === 410) throw new WebhookDeliveryError("Webhook endpoint is gone.", true);
  if (response.status >= 400 && response.status < 500) {
    throw new WebhookDeliveryError(`Webhook refused delivery (${response.status}).`, true);
  }
  throw new WebhookDeliveryError(`Webhook failed (${response.status}); retrying.`);
}
