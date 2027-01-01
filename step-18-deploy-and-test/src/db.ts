import { Client } from "pg";
import { withSpan } from "./observability.js";
import type { TenantContext } from "./tenant.js";

/**
 * The tenant router: one place that decides which Hyperdrive config a company
 * uses. Tools never see the tier; they pass their TenantContext and get a
 * company-scoped transaction back.
 */
export function bindingFor(tenant?: TenantContext | string) {
  return typeof tenant === "object" && tenant.databaseBinding === "HYPERDRIVE_ENTERPRISE"
    ? "enterprise"
    : undefined;
}

export function createClient(env: Env, tenant?: TenantContext | string): Client {
  const hyperdrive = bindingFor(tenant) === "enterprise" ? env.HYPERDRIVE_ENTERPRISE : env.HYPERDRIVE;
  const client = new Client({
    connectionString: hyperdrive.connectionString,
    ssl: { rejectUnauthorized: true },
  });
  client.on("error", (error) => console.error("pg client error:", error.message));
  return client;
}

/** One company per transaction; no pooled connection carries it to the next call. */
export async function forTenant<T>(
  env: Env,
  tenant: TenantContext | string,
  fn: (client: Client) => Promise<T>
): Promise<T> {
  const orgId = typeof tenant === "string" ? tenant : tenant.orgId;
  const client = createClient(env, tenant);
  try {
    await client.connect();
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }
}

export async function query<T = Record<string, unknown>>(
  env: Env,
  sql: string,
  params: unknown[] = [],
  tenant?: TenantContext | string
): Promise<T[]> {
  if (!tenant) {
    const client = createClient(env);
    try {
      await client.connect();
      const result = await client.query(sql, params);
      return result.rows as T[];
    } finally {
      await client.end();
    }
  }
  const orgId = typeof tenant === "string" ? tenant : tenant.orgId;
  return withSpan("neon.query", { org: orgId }, () =>
    forTenant(env, tenant, async (client) => {
      const result = await client.query(sql, params);
      return result.rows as T[];
    })
  );
}
