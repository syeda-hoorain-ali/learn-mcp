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

export async function testNeon(request: { json(): Promise<unknown> }): Promise<Response> {
  const { database, sql, values, owner } = (await request.json()) as Request;
  let db = databases.get(database);
  if (!db) databases.set(database, (db = create()));
  const connection = await db;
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
  }
}
