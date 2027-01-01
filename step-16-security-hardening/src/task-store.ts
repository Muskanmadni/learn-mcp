import type { TenantContext } from "./tenant.js";

/** Small, durable per-task state in the step 14 settings KV, under the company key. */
export interface StoredInputRequest {
  kind: "elicitation/create";
  method: "elicitation/create";
  params: {
    mode: "form";
    message: string;
    requestedSchema: {
      type: "object";
      properties: Record<string, { type: "string"; title: string }>;
      required: string[];
    };
  };
}

export async function saveProgress(
  env: Env,
  tenant: TenantContext,
  taskId: string,
  message: string
): Promise<void> {
  await env.SETTINGS.put(`org:${tenant.orgId}:task:${taskId}:progress`, message);
}

export async function getProgress(env: Env, orgId: string, taskId: string): Promise<string | undefined> {
  return (await env.SETTINGS.get(`org:${orgId}:task:${taskId}:progress`)) ?? undefined;
}

export async function saveInputRequest(
  env: Env,
  tenant: TenantContext,
  taskId: string,
  req: StoredInputRequest
): Promise<void> {
  await env.SETTINGS.put(`org:${tenant.orgId}:task:${taskId}:input-request`, JSON.stringify(req), {
    expirationTtl: 900,
  });
}

export async function getInputRequest(
  env: Env,
  orgId: string,
  taskId: string
): Promise<StoredInputRequest | undefined> {
  const raw = await env.SETTINGS.get(`org:${orgId}:task:${taskId}:input-request`);
  return raw ? (JSON.parse(raw) as StoredInputRequest) : undefined;
}

export async function clearInputRequest(env: Env, orgId: string, taskId: string): Promise<void> {
  await env.SETTINGS.delete(`org:${orgId}:task:${taskId}:input-request`);
}

export async function markCancelled(env: Env, tenant: TenantContext, taskId: string, reason: string): Promise<void> {
  await env.SETTINGS.put(
    `org:${tenant.orgId}:task:${taskId}:cancelled`,
    JSON.stringify({ reason, at: new Date().toISOString() }),
    { expirationTtl: 3600 }
  );
  await clearInputRequest(env, tenant.orgId, taskId);
}

export async function getCancelReason(env: Env, orgId: string, taskId: string): Promise<string | undefined> {
  const raw = await env.SETTINGS.get(`org:${orgId}:task:${taskId}:cancelled`);
  return raw ? (JSON.parse(raw) as { reason: string }).reason : undefined;
}
