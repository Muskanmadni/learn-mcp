import { Client, type QueryResultRow } from "pg";

/** One short-lived pg Client per query: no connection or state is kept in the Worker. */
export function createClient(env: Env): Client {
  const client = new Client({
    connectionString: env.DATABASE_URL,
    ssl: { rejectUnauthorized: true },
  });
  // A dropped connection must be logged, never become an unhandled rejection.
  client.on("error", (error) => console.error("pg client error:", error.message));
  return client;
}

export async function query<T extends QueryResultRow>(
  env: Env,
  sql: string,
  params: unknown[] = []
): Promise<T[]> {
  const client = createClient(env);
  try {
    await client.connect();
    const result = await client.query<T>(sql, params);
    return result.rows;
  } finally {
    await client.end();
  }
}
