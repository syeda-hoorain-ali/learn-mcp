// Asks one question of both designs: the flat spreadsheet, queried the simple
// way someone would use it, and the normalized tables.
import type { Query } from "../db";
import type { Row } from "./questions";

// A spreadsheet can't multiply a cell such as "11; 2", so those rows add nothing.
const FLAT_REVENUE = `coalesce(sum(
  CASE WHEN unit_price NOT LIKE '%;%' THEN unit_price::numeric * quantity::int END
), 0)::float8`;

export const COMPARISONS = {
  revenue_by_city: {
    asks: "Revenue for each customer city.",
    flat: `SELECT customer_city AS label, ${FLAT_REVENUE} AS value
           FROM staging.flat_sales WHERE org_id = $1 GROUP BY 1`,
    normalized: `SELECT c.city AS label, sum(i.quantity * i.unit_price)::float8 AS value
                 FROM customers c
                 JOIN orders o USING (org_id, customer_id)
                 JOIN order_items i USING (org_id, order_id)
                 WHERE c.org_id = $1 GROUP BY 1`,
  },
  revenue_by_product: {
    asks: "Revenue for each product.",
    flat: `SELECT product_name AS label, ${FLAT_REVENUE} AS value
           FROM staging.flat_sales WHERE org_id = $1 GROUP BY 1`,
    normalized: `SELECT p.name AS label, sum(i.quantity * i.unit_price)::float8 AS value
                 FROM order_items i
                 JOIN products p USING (org_id, product_id)
                 WHERE i.org_id = $1 GROUP BY 1`,
  },
  customers_by_city: {
    asks: "Number of customers in each city.",
    flat: `SELECT customer_city AS label, count(DISTINCT customer_email)::int AS value
           FROM staging.flat_sales WHERE org_id = $1 GROUP BY 1`,
    normalized: `SELECT city AS label, count(*)::int AS value
                 FROM customers WHERE org_id = $1 GROUP BY 1`,
  },
} as const;

export type ComparisonName = keyof typeof COMPARISONS;
export const COMPARISON_NAMES = Object.keys(COMPARISONS) as [ComparisonName, ...ComparisonName[]];

const MAX_ROWS = 20;

export interface Difference {
  label: string;
  /** null when that design has no such label at all. */
  flat: number | null;
  normalized: number | null;
}

export async function compareDesigns(query: Query, orgId: string, name: ComparisonName) {
  const read = async (sql: string) =>
    new Map(
      (await query(sql, [orgId])).map((row) => [String(row.label), Number(row.value)]),
    );
  // One at a time: a Postgres connection runs one query at once.
  const flat = await read(COMPARISONS[name].flat);
  const normalized = await read(COMPARISONS[name].normalized);

  const differences: Difference[] = [...new Set([...flat.keys(), ...normalized.keys()])]
    .map((label) => ({
      label,
      flat: flat.get(label) ?? null,
      normalized: normalized.get(label) ?? null,
    }))
    // Half a paisa is rounding, not a difference.
    .filter((d) => d.flat === null || d.normalized === null || Math.abs(d.flat - d.normalized) > 0.005)
    .sort(
      (a, b) =>
        Math.abs((b.normalized ?? 0) - (b.flat ?? 0)) -
          Math.abs((a.normalized ?? 0) - (a.flat ?? 0)) || a.label.localeCompare(b.label),
    );
  const total = (values: Map<string, number>) =>
    Math.round([...values.values()].reduce((sum, value) => sum + value, 0) * 100) / 100;

  return {
    totals: { flat: total(flat), normalized: total(normalized) },
    differences: differences.slice(0, MAX_ROWS),
    differenceCount: differences.length,
    anomalies: await findAnomalies(query, orgId),
  };
}

/** What is wrong with the spreadsheet, found in the company's own rows. */
export async function findAnomalies(query: Query, orgId: string) {
  const rows = async (sql: string) => (await query(sql, [orgId])) as Row[];

  // A customer typed with different cities, and when each one was used.
  const severalCities = await rows(`
    SELECT f.customer_name AS customer, f.customer_city AS city,
           count(DISTINCT f.order_ref)::int AS orders,
           min(f.order_date)::text AS first_order, max(f.order_date)::text AS last_order,
           c.city AS city_in_new_design
    FROM staging.flat_sales f
    JOIN customers c ON c.org_id = f.org_id AND c.email = f.customer_email
    WHERE f.org_id = $1 AND f.customer_email IN (
      SELECT customer_email FROM staging.flat_sales WHERE org_id = $1
      GROUP BY customer_email HAVING count(DISTINCT customer_city) > 1)
    GROUP BY f.customer_name, f.customer_city, c.city
    ORDER BY customer, first_order
    LIMIT ${MAX_ROWS}`);

  const [lists] = await rows(`
    SELECT count(*)::int AS rows, min(product_name) AS example
    FROM staging.flat_sales WHERE org_id = $1 AND product_name LIKE '%;%'`);

  // Deleting the row would erase these completely.
  const onOneRow = await rows(`
    SELECT 'customer' AS kind, customer_name AS name FROM staging.flat_sales
    WHERE org_id = $1 GROUP BY customer_name HAVING count(*) = 1
    UNION ALL
    SELECT 'product', item FROM staging.flat_sales,
      unnest(string_to_array(product_name, '; ')) AS item
    WHERE org_id = $1 GROUP BY item HAVING count(*) = 1
    ORDER BY kind, name
    LIMIT ${MAX_ROWS}`);

  return {
    customersWithSeveralCities: severalCities,
    rowsWithSeveralValuesInACell: {
      rows: Number(lists?.rows ?? 0),
      example: lists?.example == null ? null : String(lists.example),
    },
    storedOnOnlyOneRow: onOneRow,
  };
}
