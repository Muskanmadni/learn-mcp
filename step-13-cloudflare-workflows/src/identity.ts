import type { AuthInstance } from "./auth.js";
import { query } from "./db.js";
import { ensureSeeded } from "./seed.js";
import { newRequestId, type TenantContext, type TenantTier } from "./tenant.js";

export function rolesOf(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.filter((item): item is string => typeof item === "string");
    return typeof parsed === "string" ? [parsed] : [];
  } catch {
    return [raw];
  }
}

/**
 * The only place a company is chosen. The user picks it when connecting, so
 * the verified token speaks for one company for its whole life. Membership and
 * role are re-read from D1 on EVERY request: removal or demotion takes effect
 * on the next call, even while the old token is still valid.
 */
export async function resolveTenant(
  auth: AuthInstance,
  env: Env,
  userId: string
): Promise<TenantContext> {
  const session = await env.AUTH_DB.prepare(
    "SELECT activeOrganizationId FROM session WHERE userId = ? ORDER BY createdAt DESC LIMIT 1"
  )
    .bind(userId)
    .first<{ activeOrganizationId: string | null }>();

  const memberships = await env.AUTH_DB.prepare(
    "SELECT organizationId, role FROM member WHERE userId = ? ORDER BY createdAt ASC"
  )
    .bind(userId)
    .all<{ organizationId: string; role: string }>();

  const rows = memberships.results;
  if (rows.length === 0) {
    // No lazy company creation: a removed member must be refused on the next
    // call, not handed a fresh company. Sign-up already created one.
    throw new Error("No company membership. Reconnect or ask an admin to invite you.");
  }
  void auth; // createAuth is still needed for OAuth; keep the parameter explicit.

  const active = rows.find((row) => row.organizationId === session?.activeOrganizationId) ?? rows[0]!;
  const roles = rolesOf(active.role);
  const role = roles.includes("owner") ? "owner" : roles.includes("admin") ? "admin" : "member";

  // Control-plane lookup: the tenants table has no RLS and lives in the shared
  // database. The tier decides where business queries go, in db.ts only.
  const tenantRows = await query<{ tier: string; database_binding: string }>(
    env,
    "SELECT tier, database_binding FROM tenants WHERE org_id = $1",
    [active.organizationId]
  );
  const tier: TenantTier = tenantRows[0]?.tier === "enterprise" ? "enterprise" : "shared";
  const ctx: TenantContext = {
    orgId: active.organizationId,
    userId,
    role,
    tier,
    databaseBinding: tier === "enterprise" ? "HYPERDRIVE_ENTERPRISE" : "HYPERDRIVE",
    requestId: newRequestId(),
  };

  await ensureSeeded(env, ctx);
  return ctx;
}
