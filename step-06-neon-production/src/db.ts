import { Client } from "pg";

/**
 * Every query goes through Hyperdrive's pooled connection, never a raw Neon
 * connection string in the Worker. No client or company setting is kept in
 * memory between requests.
 */
export function createClient(env: Env): Client {
  const client = new Client({
    connectionString: env.HYPERDRIVE.connectionString,
    ssl: { rejectUnauthorized: true },
  });
  client.on("error", (error) => console.error("pg client error:", error.message));
  return client;
}

/**
 * One company per transaction. set_config(..., true) is transaction-scoped,
 * so a pooled connection can never carry the previous caller's company over.
 */
export async function forTenant<T>(
  env: Env,
  orgId: string,
  fn: (client: Client) => Promise<T>
): Promise<T> {
  const client = createClient(env);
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

/** Convenience: a parameterized query scoped to one company's transaction. */
export async function query<T = Record<string, unknown>>(
  env: Env,
  sql: string,
  params: unknown[] = [],
  orgId?: string
): Promise<T[]> {
  if (!orgId) {
    const client = createClient(env);
    try {
      await client.connect();
      const result = await client.query(sql, params);
      return result.rows as T[];
    } finally {
      await client.end();
    }
  }
  return forTenant(env, orgId, async (client) => {
    const result = await client.query(sql, params);
    return result.rows as T[];
  });
}
