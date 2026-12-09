// The SQL behind the stock tools. The company is always $1, from the verified
// sign-in, and row-level security checks it a second time. Stock on hand is the
// sum of a product's movements, so it is worked out here and never stored.
import type { Query } from "../db";
import { recordStockLow } from "../events/outbox";

/** Units of a product on open orders (waiting for approval, approved or sent). */
const ON_ORDER = `coalesce((
    SELECT sum(l.quantity - l.received_qty) FROM purchase_order_lines l
    JOIN purchase_orders o ON o.org_id = l.org_id AND o.po_id = l.po_id
    WHERE l.org_id = p.org_id AND l.product_id = p.product_id
      AND o.status IN ('pending_approval', 'approved', 'sent')), 0)::int`;

const ON_HAND = `coalesce((
    SELECT sum(m.quantity) FROM stock_movements m
    WHERE m.org_id = p.org_id AND m.product_id = p.product_id), 0)::int`;

export interface StockRow {
  sku: string;
  name: string;
  category: string;
  supplier: string;
  on_hand: number;
  reorder_point: number;
  reorder_qty: number;
  on_order: number;
  status: "low" | "ok";
  /** What to order now: the reorder quantity for a low product with nothing on order that covers it. */
  suggested_qty: number;
}

export interface StockFilters {
  category?: string;
  supplier?: string;
  /** Part of a product's name or its exact SKU. */
  search?: string;
  onlyLow?: boolean;
}

const part = (value: string | undefined) => value ?? null;

/** Stock levels, lowest relative to the reorder point first. */
export async function stockLevels(
  query: Query,
  orgId: string,
  filters: StockFilters,
  limit: number,
): Promise<{ rows: StockRow[]; total: number; low: number }> {
  const rows = await query(
    `SELECT * FROM (
       SELECT p.sku, p.name, k.name AS category, s.name AS supplier,
              ${ON_HAND} AS on_hand, p.reorder_point, p.reorder_qty, ${ON_ORDER} AS on_order
       FROM products p
       JOIN categories k ON k.org_id = p.org_id AND k.category_id = p.category_id
       JOIN suppliers s ON s.org_id = p.org_id AND s.supplier_id = p.supplier_id
       WHERE p.org_id = $1
         AND ($2::text IS NULL OR lower(k.name) = lower($2::text))
         AND ($3::text IS NULL OR strpos(lower(s.name), lower($3::text)) > 0)
         AND ($4::text IS NULL OR strpos(lower(p.name), lower($4::text)) > 0 OR p.sku = upper($4::text))
     ) x
     WHERE ($5::boolean IS NOT TRUE OR on_hand <= reorder_point)
     ORDER BY (on_hand::float8 / greatest(reorder_point, 1)), name`,
    [orgId, part(filters.category), part(filters.supplier), part(filters.search), filters.onlyLow ?? false],
  );
  const all = rows.map((row) => {
    const onHand = Number(row.on_hand);
    const onOrder = Number(row.on_order);
    const reorderPoint = Number(row.reorder_point);
    const low = onHand <= reorderPoint;
    return {
      sku: String(row.sku),
      name: String(row.name),
      category: String(row.category),
      supplier: String(row.supplier),
      on_hand: onHand,
      reorder_point: reorderPoint,
      reorder_qty: Number(row.reorder_qty),
      on_order: onOrder,
      status: low ? "low" : "ok",
      suggested_qty: low && onHand + onOrder <= reorderPoint ? Number(row.reorder_qty) : 0,
    } satisfies StockRow;
  });
  return { rows: all.slice(0, limit), total: all.length, low: all.filter((r) => r.status === "low").length };
}

/** The movement reasons a person may record. Receipts come only from a delivery. */
export const MOVEMENT_REASONS = ["sale", "adjustment", "count"] as const;
export type MovementReason = (typeof MOVEMENT_REASONS)[number];

export interface MovementInput {
  sku: string;
  /** For a count, the units counted on the shelf. Otherwise the change: negative takes stock out. */
  quantity: number;
  reason: MovementReason;
  note?: string;
}

export interface MovementResult {
  sku: string;
  name: string;
  change: number;
  on_hand: number;
  reorder_point: number;
  low: boolean;
}

/** Must run inside one transaction (the database helper does that). */
export async function recordMovement(
  query: Query,
  orgId: string,
  userId: string,
  { sku, quantity, reason, note }: MovementInput,
): Promise<MovementResult | { problem: string }> {
  // One movement per product at a time, so two sales can't both pass the check below
  // against the same on-hand count. The lock ends with the transaction.
  await query(
    "SELECT pg_advisory_xact_lock(hashtextextended('stock:' || $1::text || ':' || upper($2::text), 0))",
    [orgId, sku],
  );
  const [product] = await query(
    `SELECT p.product_id, p.name, p.reorder_point, ${ON_HAND} AS on_hand
     FROM products p WHERE p.org_id = $1 AND p.sku = upper($2::text)`,
    [orgId, sku],
  );
  if (!product) {
    const known = await query("SELECT sku FROM products WHERE org_id = $1 ORDER BY sku LIMIT 40", [orgId]);
    return { problem: `No product has the SKU "${sku}". SKUs: ${known.map((r) => r.sku).join(", ")}.` };
  }
  const before = Number(product.on_hand);
  // A count says how many are on the shelf, so the movement is the difference.
  const change = reason === "count" ? quantity - before : quantity;
  if (reason === "count" && quantity < 0) return { problem: "A count can't be negative." };
  if (change === 0) return { problem: `Nothing to record: ${product.name} already has ${before} on hand.` };
  if (reason === "sale" && quantity > 0) {
    return { problem: "A sale takes stock out, so send a negative quantity (for example -5)." };
  }
  if (before + change < 0) {
    return { problem: `That would take ${product.name} to ${before + change}. It has ${before} on hand.` };
  }
  // The lock numbers events one at a time, and stock.low is raised in this transaction.
  await query(
    `INSERT INTO stock_movements (org_id, product_id, quantity, reason, note, created_by)
     VALUES ($1, $2::int, $3::int, $4, $5, $6)`,
    [orgId, product.product_id, change, reason, note ?? null, userId],
  );
  const onHand = before + change;
  const reorderPoint = Number(product.reorder_point);
  if (before > reorderPoint && onHand <= reorderPoint) {
    await recordStockLow(query, orgId, userId, {
      sku: sku.toUpperCase(),
      name: String(product.name),
      productId: Number(product.product_id),
      onHand,
      reorderPoint,
    });
  }
  return { sku: sku.toUpperCase(), name: String(product.name), change, on_hand: onHand, reorder_point: reorderPoint, low: onHand <= reorderPoint };
}

export const GROUPINGS = {
  category: { label: "k.name", join: "JOIN categories k ON k.org_id = p.org_id AND k.category_id = p.category_id", group: "k.category_id, k.name" },
  supplier: { label: "s.name", join: "JOIN suppliers s ON s.org_id = p.org_id AND s.supplier_id = p.supplier_id", group: "s.supplier_id, s.name" },
} as const;
export type Grouping = keyof typeof GROUPINGS;
export const GROUPING_NAMES = Object.keys(GROUPINGS) as [Grouping, ...Grouping[]];

export interface SummaryRow {
  label: string;
  products: number;
  units: number;
  value: number;
  low: number;
}

/** Stock by category or by supplier: products, units on hand, their cost value and how many are low. */
export async function inventorySummary(query: Query, orgId: string, by: Grouping) {
  // Only fixed text from GROUPINGS goes into the SQL. The company is $1.
  const { label, join, group } = GROUPINGS[by];
  const rows = await query(
    `SELECT label, count(*)::int AS products, sum(on_hand)::int AS units,
            sum(on_hand * unit_cost)::float8 AS value, count(*) FILTER (WHERE on_hand <= reorder_point)::int AS low
     FROM (
       SELECT ${label} AS label, ${ON_HAND} AS on_hand, p.unit_cost, p.reorder_point
       FROM products p ${join}
       WHERE p.org_id = $1
     ) x
     GROUP BY label ORDER BY value DESC, label`,
    [orgId],
  );
  return rows.map((row) => ({
    label: String(row.label),
    products: Number(row.products),
    units: Number(row.units),
    value: Number(row.value),
    low: Number(row.low),
  })) as SummaryRow[];
}

/** A short list of products by name or SKU, for choosing one. */
export async function findProducts(query: Query, orgId: string, text: string, limit: number) {
  const rows = await query(
    `SELECT p.sku, p.name, k.name AS category, s.name AS supplier, p.unit_cost::float8 AS unit_cost, ${ON_HAND} AS on_hand
     FROM products p
     JOIN categories k ON k.org_id = p.org_id AND k.category_id = p.category_id
     JOIN suppliers s ON s.org_id = p.org_id AND s.supplier_id = p.supplier_id
     WHERE p.org_id = $1 AND (strpos(lower(p.name), lower($2::text)) > 0 OR p.sku = upper($2::text))
     ORDER BY p.name LIMIT $3`,
    [orgId, text, limit],
  );
  return rows as unknown as {
    sku: string; name: string; category: string; supplier: string; unit_cost: number; on_hand: number;
  }[];
}
