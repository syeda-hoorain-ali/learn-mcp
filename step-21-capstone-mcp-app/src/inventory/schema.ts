// Describes the design from Postgres's own catalog, so it can't drift from the
// real tables. (information_schema hides keys from a limited role.)
import type { Query } from "../db";

// Only these tables are described. The text says what the catalog can't.
const TABLES: Record<string, string> = {
  suppliers: "A company that sells to this one. Its lead time is the days from an order to the goods arriving.",
  categories: "A group of products.",
  products:
    "A product the company stocks. unit_cost is today's cost to buy one; reorder_point is the stock at or below which it is low, and reorder_qty is how many to buy then.",
  stock_movements:
    "One change to a product's stock: units in (positive) or out (negative). Stock on hand is the sum of a product's movements, never a stored number.",
  purchase_orders:
    "One order to one supplier. Its status moves from pending_approval to approved, sent and received.",
  purchase_order_lines:
    "A product on a purchase order. unit_cost is a copy on purpose: the cost agreed, which must not change when the product's unit_cost does.",
};

export interface TableDescription {
  name: string;
  about: string;
  rows: number;
  columns: { name: string; type: string; nullable: boolean }[];
  keys: string[];
}

export async function describeSchema(query: Query, orgId: string): Promise<TableDescription[]> {
  const names = Object.keys(TABLES);
  const columns = await query(
    `SELECT c.relname AS "table", a.attname AS name,
            format_type(a.atttypid, a.atttypmod) AS type, NOT a.attnotnull AS nullable
     FROM pg_catalog.pg_class c
     JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
     JOIN pg_catalog.pg_attribute a
       ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
     WHERE n.nspname = 'public' AND c.relname = ANY($1)
     ORDER BY c.relname, a.attnum`,
    [names],
  );
  // Primary keys, then foreign keys, then unique rules.
  const keys = await query(
    `SELECT c.relname AS "table", pg_get_constraintdef(k.oid) AS definition
     FROM pg_catalog.pg_constraint k
     JOIN pg_catalog.pg_class c ON c.oid = k.conrelid
     JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relname = ANY($1) AND k.contype IN ('p', 'f', 'u')
     ORDER BY c.relname, array_position(ARRAY['p', 'f', 'u'], k.contype::text), k.conname`,
    [names],
  );
  // Counted for this company only.
  const counts = await query(
    names
      .map((name) => `SELECT '${name}' AS "table", count(*)::int AS rows FROM ${name} WHERE org_id = $1`)
      .join(" UNION ALL "),
    [orgId],
  );

  return Object.entries(TABLES).map(([name, about]) => ({
    name,
    about,
    rows: Number(counts.find((row) => row.table === name)?.rows ?? 0),
    columns: columns
      .filter((row) => row.table === name)
      .map((row) => ({
        name: String(row.name),
        type: String(row.type),
        nullable: Boolean(row.nullable),
      })),
    keys: keys.filter((row) => row.table === name).map((row) => String(row.definition)),
  }));
}
