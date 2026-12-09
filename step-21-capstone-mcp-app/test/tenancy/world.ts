// The cast for the cross-company tests, connected to the real Worker and to real
// Postgres databases:
//
//   Alpha  shared tier       the attacker in most tests
//   Beta   shared tier       Alpha's neighbour in the same tables
//   Corp   enterprise tier   in its own database
//
// Each has one supplier, product, movement and purchase order that no other company may ever see.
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
  // One supplier, one product, one stock movement and one purchase order that
  // only this company has.
  const slug = name.toLowerCase();
  await db.rows(
    "INSERT INTO suppliers (org_id, supplier_id, name, email, city, lead_days) OVERRIDING SYSTEM VALUE VALUES ($1, 900, $2, $3, $4, 3)",
    [orgId, `${name} Secret Supplier`, `${slug}@secret.example`, `${name}ville`],
  );
  await db.rows(
    `INSERT INTO products (org_id, product_id, sku, category_id, supplier_id, name, unit_cost, reorder_point, reorder_qty)
     OVERRIDING SYSTEM VALUE
     SELECT $1, 900, $2, min(category_id), 900, $3, 10, 5, 20 FROM categories WHERE org_id = $1`,
    [orgId, `${name.toUpperCase()}-SECRET`, `${name} Secret Widget`],
  );
  await db.rows(
    "INSERT INTO stock_movements (org_id, product_id, quantity, reason, note) VALUES ($1, 900, 3, 'count', 'first count')",
    [orgId],
  );
  await db.rows(
    "INSERT INTO purchase_orders (org_id, po_id, po_ref, supplier_id, status, progress) OVERRIDING SYSTEM VALUE VALUES ($1, 900, $2, 900, 'sent', 'Sent')",
    [orgId, `PO-${name.toUpperCase()}-1`],
  );
  await db.rows(
    "INSERT INTO purchase_order_lines (org_id, po_id, product_id, quantity, unit_cost) VALUES ($1, 900, 900, 3, 10)",
    [orgId],
  );
  // The secret widget has a description only this company has, embedded as the
  // embed script would.
  const about = `${name} Secret cooler that keeps vaccines cold`;
  const [vector] = await testEmbedder.embed([about]);
  await db.rows(
    `UPDATE products SET description = $2, description_embedding = $3::vector, description_model = $4
     WHERE org_id = $1 AND product_id = 900`,
    [orgId, about, JSON.stringify(vector), testEmbedder.model],
  );
  await db.exec("COMMIT");
  // And one policy only this company has, added the way an admin adds it. A second
  // admin does it, because adding asks first and both calls count against a
  // person's writes each minute, which the tests on the owner rely on.
  const setup = await signUp(`${name.toLowerCase()}-setup`);
  await addMember(setup.userId, orgId, "admin");
  const added = await callConfirmed(
    "add_terms_document",
    { document: "returns", title: "Returns", text: `1. ${name} Secret rule: late deliveries are refused on form ${name.toUpperCase()}-77.` },
    (await connect(setup, orgId)).token,
  );
  if (added.isError) throw new Error(added.content[0]?.text);
  return { name, database, owner, orgId, token };
}

/** Matches anything that belongs only to this company. */
export const secretsOf = (c: Company) =>
  new RegExp(`${c.name} Secret Supplier|${c.name} Secret Widget|${c.name} Secret rule|${c.name} Secret cooler|PO-${c.name.toUpperCase()}-1|${c.name.toLowerCase()}@secret|${c.name}ville|${c.orgId}`);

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
