import { z } from "zod";
import { query } from "./db.js";
import { rolesOf } from "./identity.js";
import type { TenantContext, TenantEnvelope } from "./tenant.js";

export const tenantEnvelopeSchema = z.object({
  orgId: z.string().min(1).max(200),
  userId: z.string().min(1).max(200),
  requestId: z.string().min(1).max(200),
});

export interface AuthorityResult {
  allowed: boolean;
  role: string | null;
  reason?: string;
}

/**
 * Resolve only the routing decision from the control-plane `tenants` table.
 * The tier never comes from the CSV or from the queue message.
 */
export async function tenantFromEnvelope(
  env: Env,
  envelope: TenantEnvelope,
  role = "member"
): Promise<TenantContext> {
  const rows = await query<{ tier: string; database_binding: string }>(
    env,
    "SELECT tier, database_binding FROM tenants WHERE org_id = $1",
    [envelope.orgId]
  );
  const tier = rows[0]?.tier === "enterprise" ? "enterprise" : "shared";
  return {
    orgId: envelope.orgId,
    userId: envelope.userId,
    role,
    tier,
    databaseBinding: tier === "enterprise" ? "HYPERDRIVE_ENTERPRISE" : "HYPERDRIVE",
    requestId: envelope.requestId,
  };
}

/**
 * A message can run long after the tool call that started it, so membership and
 * role are re-read from D1 right before each consequential background write.
 */
export async function checkImportAuthority(
  env: Env,
  orgId: string,
  userId: string
): Promise<AuthorityResult> {
  const row = await env.AUTH_DB.prepare(
    "SELECT role FROM member WHERE organizationId = ? AND userId = ? LIMIT 1"
  )
    .bind(orgId, userId)
    .first<{ role: string }>();

  if (!row) {
    return {
      allowed: false,
      role: null,
      reason: "Membership in this company was removed while the import was running.",
    };
  }
  const roles = rolesOf(row.role);
  const role = roles.includes("owner") ? "owner" : roles.includes("admin") ? "admin" : "member";
  if (role !== "owner" && role !== "admin") {
    return {
      allowed: false,
      role,
      reason: "Role was demoted while the import was running. Only an owner or admin may import orders.",
    };
  }
  return { allowed: true, role };
}
