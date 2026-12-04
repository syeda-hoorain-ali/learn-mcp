// The tenant router: the one place that turns a company into a database. Tools
// get a function that runs queries, and can't tell which database it reaches.
import { forTenant, type Query } from "../db";

export type Tier = "shared" | "enterprise";

/** Where a company's data lives: its tier and the Hyperdrive binding to use. */
export interface Placement {
  tier: Tier;
  database: string;
}

export const SHARED: Placement = { tier: "shared", database: "HYPERDRIVE" };

function connectionString(env: Env, binding: string): string {
  const found = (env as unknown as Record<string, Hyperdrive | undefined>)[binding];
  // Fail closed. Falling back to the shared database would put an enterprise
  // company's new orders in the wrong place.
  if (!binding.startsWith("HYPERDRIVE") || !found?.connectionString) {
    throw new Error(`No database binding named ${binding}`);
  }
  return found.connectionString;
}

export const directory = {
  /** Reads the tenants table in the shared database. No row means shared. */
  async placementOf(env: Env, orgId: string): Promise<Placement> {
    const [row] = await forTenant(env.HYPERDRIVE.connectionString, { orgId }, (query) =>
      query("SELECT tier, database_binding FROM public.tenants WHERE org_id = $1", [orgId]),
    );
    if (!row) return SHARED;
    return { tier: row.tier as Tier, database: String(row.database_binding) };
  },
};

/** Runs queries in this company's database, inside this company's transaction. */
export function databaseFor(env: Env, tenant: Placement & { orgId: string }) {
  return <Result>(run: (query: Query) => Promise<Result>) =>
    forTenant(connectionString(env, tenant.database), tenant, run);
}
