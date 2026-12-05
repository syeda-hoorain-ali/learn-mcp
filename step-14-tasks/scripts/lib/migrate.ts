// A small migration runner. It applies the numbered SQL files in order, each one
// once, and records it in the database. The scripts use it on Neon and the tests
// use it on a throwaway Postgres.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** What the runner needs from a database connection. */
export interface MigrationDatabase {
  /** Runs SQL that may hold several statements. */
  exec(sql: string): Promise<unknown>;
  /** Runs one statement with $1, $2 parameters and returns its rows. */
  rows(sql: string, values?: unknown[]): Promise<Record<string, unknown>[]>;
}

const FILE_NAME = /^\d{3}_[a-z0-9_]+\.sql$/;

function readMigrations(directory: string) {
  const names = readdirSync(directory).filter((name) => name.endsWith(".sql")).sort();
  const numbers = new Set<string>();
  return names.map((name) => {
    if (!FILE_NAME.test(name)) throw new Error(`${name}: name it like 001_flat_sales.sql`);
    const number = name.slice(0, 3);
    if (numbers.has(number)) throw new Error(`${name}: number ${number} is used twice`);
    numbers.add(number);
    // Git on Windows may rewrite line endings, which mustn't count as a change.
    const sql = readFileSync(join(directory, name), "utf8").replaceAll("\r\n", "\n");
    return { name, sql, checksum: createHash("sha256").update(sql).digest("hex") };
  });
}

/** Applies the files that haven't run yet and returns their names. */
export async function applyMigrations(db: MigrationDatabase, directory: string): Promise<string[]> {
  const migrations = readMigrations(directory);
  // A lock held by this connection, so two runs at once can't apply a file twice.
  await db.exec("SELECT pg_advisory_lock(5005)");
  try {
    await db.exec(`CREATE TABLE IF NOT EXISTS public.schema_migrations (
      name       text        PRIMARY KEY,
      checksum   text        NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);
    const recorded = new Map(
      (await db.rows("SELECT name, checksum FROM public.schema_migrations")).map((row) => [
        String(row.name),
        String(row.checksum),
      ]),
    );

    // Check the history before changing anything.
    for (const [name, checksum] of recorded) {
      const file = migrations.find((migration) => migration.name === name);
      if (!file) throw new Error(`${name} ran on this database but the file is missing`);
      if (file.checksum !== checksum) {
        throw new Error(`${name} changed after it ran. Undo the edit and add a new migration.`);
      }
    }

    const applied: string[] = [];
    for (const { name, sql, checksum } of migrations) {
      if (recorded.has(name)) continue;
      // One transaction per file: all of it happens, or none of it.
      await db.exec("BEGIN");
      try {
        await db.exec(sql);
        await db.rows("INSERT INTO public.schema_migrations (name, checksum) VALUES ($1, $2)", [
          name,
          checksum,
        ]);
        await db.exec("COMMIT");
      } catch (error) {
        await db.exec("ROLLBACK");
        throw new Error(`${name} failed and was rolled back: ${(error as Error).message}`, {
          cause: error,
        });
      }
      applied.push(name);
    }
    return applied;
  } finally {
    await db.exec("SELECT pg_advisory_unlock(5005)");
  }
}
