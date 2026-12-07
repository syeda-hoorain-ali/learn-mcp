// Stands in for Neon, so the tests can see what the database was asked.
import type { Client } from "pg";
import { vi } from "vitest";
import { driver } from "../src/db";
import { directory, SHARED } from "../src/tenancy/router";

export const calls: { sql: string; values?: unknown[] }[] = [];

const TRANSACTION = /^(BEGIN|COMMIT|ROLLBACK|SELECT set_config)/;

/** The queries the tools asked, without the transaction around them. */
export const toolQueries = () => calls.filter((c) => !TRANSACTION.test(c.sql));

/** The companies whose transactions were opened. */
export const companies = () =>
  calls.filter((c) => c.sql.startsWith("SELECT set_config")).map((c) => c.values?.[0]);

export const database = {
  rows: [] as Record<string, unknown>[],
  error: undefined as Error | undefined,
  /** Connections that are still open. */
  open: 0,
};

/** Empties the record and answers every new connection from here. */
export function useFakeDatabase() {
  calls.length = 0;
  Object.assign(database, { rows: [], error: undefined, open: 0 });
  const connection = {
    on() {},
    async connect() {
      if (database.error) throw database.error;
      database.open++;
    },
    async query(sql: string, values?: unknown[]) {
      calls.push({ sql, values });
      return { rows: database.rows };
    },
    async end() {
      database.open--;
    },
  };
  vi.spyOn(directory, "placementOf").mockResolvedValue(SHARED);
  vi.spyOn(driver, "open").mockImplementation(() => connection as unknown as Client);
}
