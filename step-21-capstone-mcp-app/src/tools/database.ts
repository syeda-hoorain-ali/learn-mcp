import type { Query } from "../db";

/** Runs some queries in one transaction for the signed-in company. */
export type InventoryDatabase = <Result>(run: (query: Query) => Promise<Result>) => Promise<Result>;

// A small table of text, for clients that show only the text result.
export function asTable(rows: Record<string, unknown>[]): string {
  if (!rows.length) return "(none)";
  const columns = Object.keys(rows[0]!);
  const line = (values: unknown[]) => values.map((v) => v ?? "-").join(" | ");
  return [line(columns), ...rows.map((r) => line(columns.map((c) => r[c])))].join("\n");
}

export const choices = (questions: Record<string, { asks: string }>) =>
  Object.entries(questions)
    .map(([name, { asks }]) => `${name}: ${asks}`)
    .join("\n");
