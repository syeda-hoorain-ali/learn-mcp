import { Client } from "pg";
import { span } from "./observability";
import type { Tenant } from "./tenant";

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

/**
 * Runs queries inside one transaction that belongs to one company. Row-level
 * security reads app.tenant_id. The third argument, true, ends the setting with
 * the transaction, so the next user of a pooled connection never inherits it.
 */
export async function inCompany<Result>(
  query: Query,
  orgId: string,
  run: (query: Query) => Promise<Result>,
): Promise<Result> {
  await query("BEGIN");
  try {
    await query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const result = await run(query);
    await query("COMMIT");
    return result;
  } catch (error) {
    // The first error matters more than a failed rollback.
    await query("ROLLBACK").catch(() => {});
    throw error;
  }
}

/**
 * The only way the tools reach the database. The company comes from the verified
 * token, and every query runs in that company's transaction.
 */
export function forTenant<Result>(
  connectionString: string,
  { orgId }: Pick<Tenant, "orgId">,
  run: (query: Query) => Promise<Result>,
): Promise<Result> {
  // One span for the whole visit to Neon: connect, transaction and close.
  return span("db.transaction", { "tenant.org": orgId }, () =>
    withDatabase(connectionString, (query) => inCompany(query, orgId, run)),
  );
}
