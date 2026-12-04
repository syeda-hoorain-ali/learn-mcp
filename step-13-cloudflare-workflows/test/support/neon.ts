// Two real Postgres databases in memory, standing in for Neon, with every
// migration applied. This runs in Node, beside the Workers runtime the tests run
// in, and the tests reach it through the TEST_NEON service binding.
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { applyMigrations } from "../../scripts/lib/migrate";

interface Request {
  database: "shared" | "enterprise";
  sql: string;
  values?: unknown[];
  /** Runs as the owner, the way the scripts on your computer do. */
  owner?: boolean;
  /** Which connection is asking. */
  client: string;
}

async function create() {
  const db = new PGlite({ extensions: { vector } });
  await applyMigrations(
    {
      exec: (sql) => db.exec(sql),
      rows: async (sql, values) => (await db.query<Record<string, unknown>>(sql, values)).rows,
    },
    "db/migrations",
  );
  // Everything the Worker does has only the connector role's rights.
  await db.exec("SET ROLE app_connector");
  return db;
}

const databases = new Map<string, Promise<PGlite>>();

// Each database here is a single connection, but a request and a background run
// can ask at the same time. So one transaction has it until it ends, and everyone
// else waits their turn.
const holders = new Map<string, { client: string; ended: Promise<void>; end: () => void }>();

async function turn(database: string, client: string) {
  for (let held = holders.get(database); held && held.client !== client; held = holders.get(database)) {
    await held.ended;
  }
}

function note(database: string, client: string, sql: string) {
  if (sql === "BEGIN") {
    let end!: () => void;
    const ended = new Promise<void>((resolve) => (end = resolve));
    holders.set(database, { client, ended, end });
  } else if (sql === "COMMIT" || sql === "ROLLBACK") {
    const held = holders.get(database);
    holders.delete(database);
    held?.end();
  }
}

export async function testNeon(request: { json(): Promise<unknown> }): Promise<Response> {
  const { database, sql, values, owner, client } = (await request.json()) as Request;
  let db = databases.get(database);
  if (!db) databases.set(database, (db = create()));
  const connection = await db;
  await turn(database, client);
  // Taken before the first await below, so nobody slips in between.
  if (sql === "BEGIN") note(database, client, sql);
  try {
    if (owner) {
      await connection.exec("RESET ROLE");
      try {
        // exec, for scripts that send several statements at once.
        if (!values) return Response.json({ rows: (await connection.exec(sql)).at(-1)?.rows ?? [] });
        return Response.json({ rows: (await connection.query(sql, values)).rows });
      } finally {
        await connection.exec("SET ROLE app_connector").catch(() => {});
      }
    }
    return Response.json({ rows: (await connection.query(sql, values)).rows });
  } catch (error) {
    const { message, code } = error as { message: string; code?: string };
    return Response.json({ error: { message, code } });
  } finally {
    if (sql !== "BEGIN") note(database, client, sql);
  }
}
