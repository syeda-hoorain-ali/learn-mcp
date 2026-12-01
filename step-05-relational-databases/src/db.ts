import { Client } from "pg";

/** Runs one fixed query. Values go in $1, $2 and are never pasted into the SQL. */
export type Query = (sql: string, values?: unknown[]) => Promise<Record<string, unknown>[]>;

/** How a connection is made. Tests replace it, as they have no Neon to reach. */
export const driver = {
  open: (connectionString: string) =>
    new Client({ connectionString, connectionTimeoutMillis: 10_000, query_timeout: 10_000 }),
};

/** Opens a connection for one call and always closes it. */
export async function withDatabase<Result>(
  connectionString: string,
  run: (query: Query) => Promise<Result>,
): Promise<Result> {
  // Never share a connection between requests: a Worker can't pass one on.
  const client = driver.open(connectionString);
  // The connection can report errors outside any query, and an unheard one would
  // crash the request. On Workers this happens even on a normal close. A failed
  // query still throws by itself.
  let closing = false;
  client.on("error", (error) => {
    if (!closing) console.error("Database connection error:", error.message);
  });
  await client.connect();
  try {
    return await run(async (sql, values) => (await client.query(sql, values)).rows);
  } finally {
    closing = true;
    await client.end();
  }
}
