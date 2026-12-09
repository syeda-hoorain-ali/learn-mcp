// The SQL behind the purchase-order tools. The company is always $1, from the
// verified sign-in, and row-level security checks it a second time.
import type { Query } from "../db";

export const PO_STATUSES = [
  "pending_approval", "approved", "sent", "received", "refused", "expired", "cancelled", "failed",
] as const;
export type PoStatus = (typeof PO_STATUSES)[number];

/** Statuses of an order that is still on its way. */
export const OPEN_STATUSES: PoStatus[] = ["pending_approval", "approved", "sent"];

export interface PurchaseOrder {
  po_ref: string;
  created_date: string;
  supplier: string;
  status: PoStatus;
  progress: string;
  reason: string | null;
  products: string;
  total: number;
}

export interface OrderFilters {
  status?: PoStatus;
  /** Part of a supplier's name. */
  supplier?: string;
  /** Part of a product's name. */
  product?: string;
}

// A page ends at one order and the next starts after it, so orders added in the
// meantime don't shift the pages, as skipping rows with OFFSET would.
const encodeCursor = (id: number) => btoa(`po/${id}`);

export function decodeCursor(cursor: string): number | null {
  try {
    const match = /^po\/(\d{1,9})$/.exec(atob(cursor));
    return match ? Number(match[1]) : null;
  } catch {
    return null;
  }
}

const TOTAL = "sum(l.quantity * l.unit_cost)::float8";

const toOrder = ({ po_id: _, ...row }: Record<string, unknown>) =>
  ({ ...row, total: Number(row.total) }) as unknown as PurchaseOrder;

export async function listPurchaseOrders(
  query: Query,
  orgId: string,
  filters: OrderFilters,
  limit: number,
  after: number | null = null,
): Promise<{ orders: PurchaseOrder[]; nextCursor: string | null }> {
  const rows = await query(
    `SELECT o.po_id, o.po_ref, o.created_at::date::text AS created_date, s.name AS supplier,
            o.status, o.progress, o.reason,
            string_agg(p.name || ' x ' || l.quantity, ', ' ORDER BY p.name) AS products,
            ${TOTAL} AS total
     FROM purchase_orders o
     JOIN suppliers s ON s.org_id = o.org_id AND s.supplier_id = o.supplier_id
     JOIN purchase_order_lines l ON l.org_id = o.org_id AND l.po_id = o.po_id
     JOIN products p ON p.org_id = l.org_id AND p.product_id = l.product_id
     WHERE o.org_id = $1
       AND ($2::text IS NULL OR o.status = $2::text)
       AND ($3::text IS NULL OR strpos(lower(s.name), lower($3::text)) > 0)
       AND ($4::text IS NULL OR EXISTS (
             SELECT 1 FROM purchase_order_lines x
             JOIN products q ON q.org_id = x.org_id AND q.product_id = x.product_id
             WHERE x.org_id = $1 AND x.po_id = o.po_id
               AND strpos(lower(q.name), lower($4::text)) > 0))
       AND ($5::int IS NULL OR o.po_id < $5::int)
     GROUP BY o.po_id, o.po_ref, o.created_at, s.name, o.status, o.progress, o.reason
     ORDER BY o.po_id DESC
     LIMIT $6`,
    [orgId, filters.status ?? null, filters.supplier ?? null, filters.product ?? null, after, limit + 1],
  );
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    orders: page.map(toOrder),
    nextCursor: rows.length > limit && last ? encodeCursor(Number(last.po_id)) : null,
  };
}

export interface OrderDetail extends PurchaseOrder {
  po_id: number;
  supplier_email: string;
  lead_days: number;
  created_by: string | null;
  approved_by: string | null;
  run_id: string | null;
  lines: { sku: string; product: string; quantity: number; received: number; unit_cost: number }[];
}

/** One order with its lines, by its number (such as PO-1001). */
export async function findPurchaseOrder(query: Query, orgId: string, poRef: string): Promise<OrderDetail | null> {
  const [head] = await query(
    `SELECT o.po_id, o.po_ref, o.created_at::date::text AS created_date, s.name AS supplier,
            s.email AS supplier_email, s.lead_days, o.status, o.progress, o.reason,
            o.created_by, o.approved_by, o.run_id::text AS run_id
     FROM purchase_orders o
     JOIN suppliers s ON s.org_id = o.org_id AND s.supplier_id = o.supplier_id
     WHERE o.org_id = $1 AND upper(o.po_ref) = upper($2::text)`,
    [orgId, poRef],
  );
  if (!head) return null;
  const lines = await query(
    `SELECT p.sku, p.name AS product, l.quantity::int AS quantity, l.received_qty::int AS received, l.unit_cost::float8 AS unit_cost
     FROM purchase_order_lines l
     JOIN products p ON p.org_id = l.org_id AND p.product_id = l.product_id
     WHERE l.org_id = $1 AND l.po_id = $2::int ORDER BY p.name`,
    [orgId, head.po_id],
  );
  const mapped = lines.map((l) => ({
    sku: String(l.sku), product: String(l.product), quantity: Number(l.quantity), received: Number(l.received), unit_cost: Number(l.unit_cost),
  }));
  return {
    po_id: Number(head.po_id),
    po_ref: String(head.po_ref),
    created_date: String(head.created_date),
    supplier: String(head.supplier),
    supplier_email: String(head.supplier_email),
    lead_days: Number(head.lead_days),
    status: head.status as PoStatus,
    progress: String(head.progress),
    reason: head.reason === null ? null : String(head.reason),
    created_by: head.created_by === null ? null : String(head.created_by),
    approved_by: head.approved_by === null ? null : String(head.approved_by),
    run_id: head.run_id === null ? null : String(head.run_id),
    products: mapped.map((l) => `${l.product} x ${l.quantity}`).join(", "),
    total: money(mapped),
    lines: mapped,
  };
}

const money = (lines: { quantity: number; unit_cost: number }[]) =>
  Math.round(lines.reduce((total, l) => total + l.quantity * l.unit_cost, 0) * 100) / 100;

export interface NewPurchaseOrder {
  /** A supplier's name or email, as stored. */
  supplier: string;
  /** Each product by its SKU or full name. */
  items: { product: string; quantity: number }[];
}

export interface Matched {
  supplier: { id: number; name: string; email: string } | null;
  lines: { productId: number; sku: string; product: string; quantity: number; unit_cost: number }[];
}

const names = (rows: Record<string, unknown>[], key = "name") => rows.map((r) => String(r[key])).join("; ");

/**
 * Finds the supplier and products by name or SKU, within one company, and checks
 * that the supplier is the one who sells each product. Reads only.
 */
export async function matchPurchaseOrder(
  query: Query,
  orgId: string,
  { supplier, items }: { supplier?: string; items: NewPurchaseOrder["items"] },
): Promise<Matched | { problem: string }> {
  let seller: Matched["supplier"] = null;
  if (supplier !== undefined) {
    const found = await query(
      `SELECT supplier_id, name, email FROM suppliers
       WHERE org_id = $1 AND (lower(name) = lower($2) OR lower(email) = lower($2)) LIMIT 2`,
      [orgId, supplier],
    );
    if (found.length > 1) return { problem: `More than one supplier is called "${supplier}". Use the supplier's email.` };
    const row = found[0];
    if (!row) {
      const known = await query("SELECT name FROM suppliers WHERE org_id = $1 ORDER BY name LIMIT 30", [orgId]);
      if (!known.length) return { problem: "This company has no suppliers yet, so it can't make purchase orders." };
      // The same words whether the name is unknown or belongs to another company.
      return { problem: `No supplier matches "${supplier}". Suppliers include: ${names(known)}.` };
    }
    seller = { id: Number(row.supplier_id), name: String(row.name), email: String(row.email) };
  }
  if (!items.length) return { supplier: seller, lines: [] };

  const wanted = items.map((item) => item.product.trim().toLowerCase());
  if (new Set(wanted).size !== wanted.length) {
    return { problem: "A product is listed twice. List each product once, with its total quantity." };
  }
  const products = await query(
    `SELECT product_id, sku, name, supplier_id, unit_cost::float8 AS cost FROM products
     WHERE org_id = $1 AND (lower(name) = ANY($2::text[]) OR lower(sku) = ANY($2::text[]))`,
    [orgId, wanted],
  );
  const lines = items.map((item) => ({
    item,
    found: products.find(
      (p) => String(p.name).toLowerCase() === item.product.trim().toLowerCase() || String(p.sku).toLowerCase() === item.product.trim().toLowerCase(),
    ),
  }));
  const unknown = lines.filter((line) => !line.found).map((line) => `"${line.item.product}"`);
  if (unknown.length) {
    const known = await query("SELECT name FROM products WHERE org_id = $1 ORDER BY name LIMIT 40", [orgId]);
    return { problem: `No product matches ${unknown.join(", ")}. Products: ${names(known)}.` };
  }
  if (seller) {
    const wrong = lines.filter((line) => Number(line.found!.supplier_id) !== seller!.id);
    if (wrong.length) {
      const who = await query(
        `SELECT p.name AS product, s.name AS supplier FROM products p
         JOIN suppliers s ON s.org_id = p.org_id AND s.supplier_id = p.supplier_id
         WHERE p.org_id = $1 AND p.product_id = ANY($2::int[])`,
        [orgId, wrong.map((line) => Number(line.found!.product_id))],
      );
      return {
        problem: `${seller.name} doesn't supply ${who.map((r) => `${r.product} (${r.supplier})`).join("; ")}. One purchase order goes to one supplier: make a separate order for each.`,
      };
    }
  }
  return {
    supplier: seller,
    lines: lines.map(({ item, found }) => ({
      productId: Number(found!.product_id),
      sku: String(found!.sku),
      product: String(found!.name),
      quantity: item.quantity,
      unit_cost: Number(found!.cost),
    })),
  };
}

export interface SavedPurchaseOrder {
  po_id: number;
  po_ref: string;
  created_date: string;
  supplier: string;
  status: PoStatus;
  items: { product: string; quantity: number; unit_cost: number }[];
  total: number;
}

async function orderWhere(
  query: Query,
  orgId: string,
  column: "draft_id" | "idempotency_key",
  value: string,
): Promise<{ order: SavedPurchaseOrder; hash: string | null } | null> {
  const rows = await query(
    `SELECT o.po_id, o.po_ref, o.created_at::date::text AS created_date, s.name AS supplier, o.status,
            p.name AS product, l.quantity::int AS quantity, l.unit_cost::float8 AS unit_cost, o.request_hash
     FROM purchase_orders o
     JOIN suppliers s ON s.org_id = o.org_id AND s.supplier_id = o.supplier_id
     JOIN purchase_order_lines l ON l.org_id = o.org_id AND l.po_id = o.po_id
     JOIN products p ON p.org_id = l.org_id AND p.product_id = l.product_id
     WHERE o.org_id = $1 AND o.${column} = $2::${column === "draft_id" ? "uuid" : "text"}
     ORDER BY p.name`,
    [orgId, value],
  );
  if (!rows.length) return null;
  const items = rows.map((r) => ({ product: String(r.product), quantity: Number(r.quantity), unit_cost: Number(r.unit_cost) }));
  const [first] = rows;
  const order: SavedPurchaseOrder = {
    po_id: Number(first!.po_id),
    po_ref: String(first!.po_ref),
    created_date: String(first!.created_date),
    supplier: String(first!.supplier),
    status: first!.status as PoStatus,
    items,
    total: money(items),
  };
  return { order, hash: first!.request_hash === null ? null : String(first!.request_hash) };
}

/** What an order is, whatever the capitals, spacing or order of its products. */
async function fingerprint({ supplier, items }: NewPurchaseOrder): Promise<string> {
  const lines = items.map((i) => [i.product.trim().toLowerCase(), i.quantity] as const).sort();
  const text = JSON.stringify([supplier.trim().toLowerCase(), lines]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// One new order (or event) per company at a time. The lock ends with the transaction.
const lockOrders = (query: Query, orgId: string) =>
  query("SELECT pg_advisory_xact_lock(hashtextextended('orders:' || $1::text, 0))", [orgId]);

/**
 * Must run inside one transaction (the database helper does that). Everything is
 * checked before the first insert, and any error undoes the whole order. Given a
 * draft's id, a second call for the same draft returns the order already saved,
 * and the same goes for an idempotency key unless that key was used for another
 * order. `created` is false for an order that was already there.
 */
export async function createPurchaseOrder(
  query: Query,
  orgId: string,
  userId: string,
  { supplier, items }: NewPurchaseOrder,
  draftId: string | null = null,
  idempotencyKey: string | null = null,
): Promise<{ order: SavedPurchaseOrder; created: boolean } | { problem: string }> {
  const hash = idempotencyKey ? await fingerprint({ supplier, items }) : null;
  if (idempotencyKey) {
    await lockOrders(query, orgId);
    const earlier = await orderWhere(query, orgId, "idempotency_key", idempotencyKey);
    if (earlier) {
      if (earlier.hash !== hash) {
        return {
          problem:
            "That idempotency_key was already used for a different order. Send a new key for a new order, or the same key and the same order to retry.",
        };
      }
      return { order: earlier.order, created: false };
    }
  }
  if (draftId) {
    await lockOrders(query, orgId);
    const saved = await orderWhere(query, orgId, "draft_id", draftId);
    if (saved) return { order: saved.order, created: false };
  }
  const matched = await matchPurchaseOrder(query, orgId, { supplier, items });
  if ("problem" in matched) return matched;
  const seller = matched.supplier!;

  // Held so two orders can't take the same number.
  await lockOrders(query, orgId);
  const [inserted] = await query(
    `INSERT INTO purchase_orders (org_id, supplier_id, po_ref, created_by, draft_id, idempotency_key, request_hash)
     SELECT $1::text, $2::int,
            'PO-' || (coalesce(max(substring(po_ref FROM '^PO-([0-9]{1,9})$')::int), 1000) + 1),
            $3::text, $4::uuid, $5::text, $6::text
     FROM purchase_orders WHERE org_id = $1::text
     RETURNING po_id, po_ref, created_at::date::text AS created_date, status`,
    [orgId, seller.id, userId, draftId, idempotencyKey, hash],
  );
  for (const line of matched.lines) {
    // The cost is copied from the product here. The caller never sends one.
    await query(
      `INSERT INTO purchase_order_lines (org_id, po_id, product_id, quantity, unit_cost)
       SELECT org_id, $2::int, product_id, $4::int, unit_cost
       FROM products WHERE org_id = $1 AND product_id = $3::int`,
      [orgId, inserted!.po_id, line.productId, line.quantity],
    );
  }
  const saved = matched.lines.map(({ product, quantity, unit_cost }) => ({ product, quantity, unit_cost }));
  return {
    created: true,
    order: {
      po_id: Number(inserted!.po_id),
      po_ref: String(inserted!.po_ref),
      created_date: String(inserted!.created_date),
      supplier: seller.name,
      status: inserted!.status as PoStatus,
      items: saved,
      total: money(saved),
    },
  };
}

/** The most suppliers or products the reorder form lists. */
export const FORM_LIMIT = 200;

export interface FormOptions {
  suppliers: { name: string; email: string; city: string }[];
  products: { sku: string; name: string; supplier: string; unit_cost: number; on_hand: number; suggested_qty: number }[];
  /** True when a list was cut off at FORM_LIMIT. */
  cut: boolean;
}

/** What the reorder form needs to fill its lists. Reads only. */
export async function reorderFormOptions(query: Query, orgId: string): Promise<FormOptions> {
  const suppliers = await query(
    "SELECT name, email, city FROM suppliers WHERE org_id = $1 ORDER BY name, email LIMIT $2",
    [orgId, FORM_LIMIT + 1],
  );
  const products = await query(
    `SELECT p.sku, p.name, s.name AS supplier, p.unit_cost::float8 AS unit_cost, h.on_hand::int AS on_hand,
            CASE WHEN h.on_hand + o.on_order <= p.reorder_point THEN p.reorder_qty ELSE 0 END AS suggested_qty
     FROM products p
     JOIN suppliers s ON s.org_id = p.org_id AND s.supplier_id = p.supplier_id
     CROSS JOIN LATERAL (SELECT coalesce(sum(m.quantity), 0) AS on_hand FROM stock_movements m
                         WHERE m.org_id = p.org_id AND m.product_id = p.product_id) h
     CROSS JOIN LATERAL (SELECT coalesce(sum(l.quantity - l.received_qty), 0) AS on_order FROM purchase_order_lines l
                         JOIN purchase_orders o ON o.org_id = l.org_id AND o.po_id = l.po_id
                         WHERE l.org_id = p.org_id AND l.product_id = p.product_id
                           AND o.status IN ('pending_approval', 'approved', 'sent')) o
     WHERE p.org_id = $1 ORDER BY p.name LIMIT $2`,
    [orgId, FORM_LIMIT + 1],
  );
  return {
    suppliers: suppliers.slice(0, FORM_LIMIT) as unknown as FormOptions["suppliers"],
    products: products.slice(0, FORM_LIMIT).map((p) => ({
      sku: String(p.sku), name: String(p.name), supplier: String(p.supplier), unit_cost: Number(p.unit_cost),
      on_hand: Number(p.on_hand), suggested_qty: Number(p.suggested_qty),
    })),
    cut: suppliers.length > FORM_LIMIT || products.length > FORM_LIMIT,
  };
}

/** Orders still on their way, for the dashboard. */
export async function openOrderTotals(query: Query, orgId: string) {
  const [row] = await query(
    `SELECT count(DISTINCT o.po_id)::int AS orders, coalesce(sum(l.quantity * l.unit_cost), 0)::float8 AS value
     FROM purchase_orders o JOIN purchase_order_lines l ON l.org_id = o.org_id AND l.po_id = o.po_id
     WHERE o.org_id = $1 AND o.status IN ('pending_approval', 'approved', 'sent')`,
    [orgId],
  );
  return { orders: Number(row?.orders ?? 0), value: Number(row?.value ?? 0) };
}
