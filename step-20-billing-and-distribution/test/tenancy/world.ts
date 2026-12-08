// The cast for the cross-company tests, connected to the real Worker and to real
// Postgres databases:
//
//   Alpha  shared tier       the attacker in most tests
//   Beta   shared tier       Alpha's neighbour in the same tables
//   Corp   enterprise tier   in its own database
//
// Each has one order that no other company may ever see.
import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { vi } from "vitest";
import { driver, type Query } from "../../src/db";
import { directory } from "../../src/tenancy/router";
import { seedCompany } from "../../scripts/lib/seed";
import { testEmbedder } from "../../src/search/embeddings";
import { callConfirmed, callTool } from "../client";
import { setTier } from "../../scripts/lib/tier";
import type { MigrationDatabase } from "../../scripts/lib/migrate";
import { addMember, connect, signUp, type User } from "../oauth";

type DatabaseName = "shared" | "enterprise";

const { TEST_NEON } = env as unknown as { TEST_NEON: Fetcher };

async function ask(database: DatabaseName, sql: string, values: unknown[] | undefined, client: string) {
  const owner = client === "owner";
  const response = await TEST_NEON.fetch("http://neon.test/", {
    method: "POST",
    body: JSON.stringify({ database, sql, values, owner, client }),
  });
  const reply = (await response.json()) as {
    rows?: Record<string, unknown>[];
    error?: { message: string; code?: string };
  };
  if (reply.error) throw Object.assign(new Error(reply.error.message), { code: reply.error.code });
  return reply.rows!;
}

const asOwner = (database: DatabaseName): MigrationDatabase => ({
  exec: (sql) => ask(database, sql, undefined, "owner"),
  rows: (sql, values) => ask(database, sql, values ?? [], "owner"),
});

/** Every statement the Worker sent, with the database it reached. */
export const sent: { database: DatabaseName; sql: string; values?: unknown[] }[] = [];

// The real tier lookup, put back over test/setup.ts's stand-in. Setup runs again
// for every file, so this checks each time (files can share one runtime).
function useRealDatabases() {
  if (vi.isMockFunction(directory.placementOf)) vi.mocked(directory.placementOf).mockRestore();
  vi.spyOn(driver, "open").mockImplementation((connectionString) => {
    const database = new URL(connectionString).pathname.slice(1) as DatabaseName;
    const client = crypto.randomUUID();
    const query: Query = async (sql, values) => {
      sent.push({ database, sql, values });
      return ask(database, sql, values, client);
    };
    return {
      on() {},
      async connect() {},
      async end() {},
      query: async (sql: string, values?: unknown[]) => ({ rows: await query(sql, values) }),
    } as unknown as Client;
  });
}

export interface Company {
  name: "Alpha" | "Beta" | "Corp";
  database: DatabaseName;
  owner: User;
  orgId: string;
  token: string;
}

async function company(name: Company["name"], database: DatabaseName): Promise<Company> {
  const owner = await signUp(name.toLowerCase());
  const { token, claims } = await connect(owner);
  const orgId = claims.org_id as string;
  if (database === "enterprise") await setTier(asOwner("shared"), orgId, "enterprise");
  await seedCompany(asOwner(database), orgId);

  const db = asOwner(database);
  await db.exec("BEGIN");
  await db.rows("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
  await db.rows(
    "INSERT INTO customers (org_id, customer_id, name, email, city) OVERRIDING SYSTEM VALUE VALUES ($1, 900, $2, $3, $4)",
    [orgId, `${name} Secret Buyer`, `${name.toLowerCase()}@secret.example`, `${name}ville`],
  );
  await db.rows(
    "INSERT INTO orders (org_id, order_id, customer_id, order_ref, order_date) OVERRIDING SYSTEM VALUE VALUES ($1, 900, 900, $2, '2027-01-01')",
    [orgId, `SO-${name.toUpperCase()}-1`],
  );
  await db.rows(
    "INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) SELECT $1, 900, min(product_id), 3, 10 FROM products WHERE org_id = $1",
    [orgId],
  );
  // One product only this company has a description like, embedded as the embed
  // script would.
  const about = `${name} Secret cooler that keeps vaccines cold`;
  const [vector] = await testEmbedder.embed([about]);
  await db.rows(
    `UPDATE products SET description = $2, description_embedding = $3::vector, description_model = $4
     WHERE org_id = $1 AND product_id = (SELECT min(product_id) FROM products WHERE org_id = $1)`,
    [orgId, about, JSON.stringify(vector), testEmbedder.model],
  );
  await db.exec("COMMIT");
  // And one policy only this company has, added the way an admin adds it. A second
  // admin does it, because adding asks first and both calls count against a
  // person's writes each minute, which the tests on the owner rely on.
  const setup = await signUp(`${name.toLowerCase()}-setup`);
  await addMember(setup.userId, orgId, "admin");
  const added = await callConfirmed(
    "add_policy_document",
    { document: "returns", title: "Returns", text: `1. ${name} Secret rule: opened goods return on form ${name.toUpperCase()}-77.` },
    (await connect(setup, orgId)).token,
  );
  if (added.isError) throw new Error(added.content[0]?.text);
  return { name, database, owner, orgId, token };
}

/** Matches anything that belongs only to this company. */
export const secretsOf = (c: Company) =>
  new RegExp(`${c.name} Secret Buyer|${c.name} Secret rule|${c.name} Secret cooler|SO-${c.name.toUpperCase()}-1|${c.name.toLowerCase()}@secret|${c.name}ville|${c.orgId}`);

export async function createWorld() {
  // The Worker's database lookups must be real before anyone connects.
  useRealDatabases();
  const alpha = await company("Alpha", "shared");
  const beta = await company("Beta", "shared");
  const corp = await company("Corp", "enterprise");
  sent.length = 0;
  return { alpha, beta, corp };
}

export { asOwner };
