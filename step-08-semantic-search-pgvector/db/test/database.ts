// A throwaway Postgres with every migration applied.
import { PGlite } from "@electric-sql/pglite";
import type { MigrationDatabase } from "../../scripts/lib/migrate";

export const MIGRATIONS = "db/migrations";

export function runnerFor(db: PGlite): MigrationDatabase {
  return {
    exec: (sql) => db.exec(sql),
    rows: async (sql, values) => (await db.query<Record<string, unknown>>(sql, values)).rows,
  };
}
