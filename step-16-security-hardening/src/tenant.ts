
export type TenantTier = "shared" | "enterprise";

/** Resolved once from the verified token, then handed to every handler. */
export interface TenantContext {
  orgId: string;
  userId: string;
  role: string;
  tier: TenantTier;
  databaseBinding: "HYPERDRIVE" | "HYPERDRIVE_ENTERPRISE";
  requestId: string;
}

/** Carried with every future queue message, Workflow run, task and event. */
export interface TenantEnvelope {
  orgId: string;
  userId: string;
  requestId: string;
}

export function tenantKey(ctx: TenantContext, ...parts: string[]): string {
  return ["org", ctx.orgId, ...parts].join(":");
}

export function tenantObjectName(ctx: TenantContext, name: string): string {
  return tenantKey(ctx, "object", name);
}

export function tenantEnvelope(ctx: TenantContext): TenantEnvelope {
  return { orgId: ctx.orgId, userId: ctx.userId, requestId: ctx.requestId };
}

export function newRequestId(): string {
  return crypto.randomUUID();
}
