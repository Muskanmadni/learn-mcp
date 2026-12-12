import type { AuthInstance } from "./auth.js";
import { ensureSeeded } from "./seed.js";

/** Resolved once per request from the verified token, never from tool input. */
export interface Identity {
  userId: string;
  orgId: string;
  role: string;
  keyPrefix: string;
}

function rolesOf(raw: string | null): string[] {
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
 * The access token gives us the user id (sub). Membership and the active
 * company are re-read from D1 on every request, so removal or demotion takes
 * effect on the next call. A first-time user gets a personal company.
 */
export async function resolveIdentity(auth: AuthInstance, env: Env, userId: string): Promise<Identity> {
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

  let rows = memberships.results;
  if (rows.length === 0) {
    const user = await env.AUTH_DB.prepare("SELECT name, email FROM user WHERE id = ?")
      .bind(userId)
      .first<{ name: string; email: string }>();
    const displayName = user?.name || user?.email || "My company";
    await auth.api.createOrganization({
      body: {
        name: `${displayName}'s company`,
        slug: `personal-${userId.slice(0, 8)}`,
        userId,
      },
    });
    const created = await env.AUTH_DB.prepare(
      "SELECT organizationId, role FROM member WHERE userId = ? ORDER BY createdAt ASC LIMIT 1"
    )
      .bind(userId)
      .first<{ organizationId: string; role: string }>();
    if (!created) {
      throw new Error("Could not create the user's personal company.");
    }
    rows = [created];
  }

  const active = rows.find((row) => row.organizationId === session?.activeOrganizationId) ?? rows[0]!;
  const roles = rolesOf(active.role);
  const role = roles.includes("owner") ? "owner" : roles.includes("admin") ? "admin" : "member";

  // First request for a new company gets demo sales data; never overwrite real data.
  await ensureSeeded(env, active.organizationId);

  return {
    userId,
    orgId: active.organizationId,
    role,
    keyPrefix: `org:${active.organizationId}:user:${userId}:note:`,
  };
}
