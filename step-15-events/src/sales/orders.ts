// The SQL behind the order tools. The company is always $1, from the verified
// sign-in, and row-level security checks it a second time.
import { recordOrderEvents } from "../events/outbox";
import type { Query } from "../db";
import { LINE, REVENUE } from "./questions";

export interface Order {
  order_ref: string;
  order_date: string;
  customer: string;
  city: string;
  products: string;
  total: number;
}

export interface OrderFilters {
  from?: string;
  to?: string;
  /** Part of a customer's name. */
  customer?: string;
  /** Part of a product's name. */
  product?: string;
}

// A page ends at one order and the next starts after it, so orders added in the
// meantime don't shift the pages, as skipping rows with OFFSET would.
interface Position {
  date: string;
  id: number;
}

const encodeCursor = ({ date, id }: Position) => btoa(`${date}/${id}`);

export function decodeCursor(cursor: string): Position | null {
  try {
    const match = /^(\d{4}-\d{2}-\d{2})\/(\d{1,9})$/.exec(atob(cursor));
    if (!match || Number.isNaN(Date.parse(match[1]!))) return null;
    return { date: match[1]!, id: Number(match[2]) };
  } catch {
    return null;
  }
}

export async function listOrders(
  query: Query,
  orgId: string,
  filters: OrderFilters,
  limit: number,
  after: Position | null = null,
): Promise<{ orders: Order[]; nextCursor: string | null }> {
  const rows = await query(
    `SELECT o.order_id, o.order_ref, o.order_date::text AS order_date,
            c.name AS customer, c.city,
            string_agg(p.name || ' x ' || i.quantity, ', ' ORDER BY p.name) AS products,
            ${REVENUE} AS total
     FROM orders o
     JOIN customers c USING (org_id, customer_id)
     JOIN order_items i USING (org_id, order_id)
     JOIN products p USING (org_id, product_id)
     WHERE o.org_id = $1
       AND ($2::date IS NULL OR o.order_date >= $2::date)
       AND ($3::date IS NULL OR o.order_date <= $3::date)
       AND ($4::text IS NULL OR strpos(lower(c.name), lower($4::text)) > 0)
       AND ($5::text IS NULL OR EXISTS (
             SELECT 1 FROM order_items x
             JOIN products q USING (org_id, product_id)
             WHERE x.org_id = $1 AND x.order_id = o.order_id
               AND strpos(lower(q.name), lower($5::text)) > 0))
       AND ($6::date IS NULL OR (o.order_date, o.order_id) < ($6::date, $7::int))
     GROUP BY o.order_id, o.order_ref, o.order_date, c.name, c.city
     ORDER BY o.order_date DESC, o.order_id DESC
     LIMIT $8`,
    [
      orgId,
      filters.from ?? null,
      filters.to ?? null,
      filters.customer ?? null,
      filters.product ?? null,
      after?.date ?? null,
      after?.id ?? null,
      // One extra row shows whether there is another page.
      limit + 1,
    ],
  );
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    orders: page.map(({ order_id: _, ...order }) => order as unknown as Order),
    nextCursor:
      rows.length > limit && last
        ? encodeCursor({ date: String(last.order_date), id: Number(last.order_id) })
        : null,
  };
}

const GROUPINGS = {
  month: { label: "to_char(o.order_date, 'YYYY-MM')", group: "1", order: "label DESC" },
  product: { label: "p.name", group: "p.product_id, p.name", order: "revenue DESC, label" },
  customer: { label: "c.name", group: "c.customer_id, c.name", order: "revenue DESC, label" },
} as const;

export type Grouping = keyof typeof GROUPINGS;
export const GROUPING_NAMES = Object.keys(GROUPINGS) as [Grouping, ...Grouping[]];

export interface Totals {
  orders: number;
  units: number;
  revenue: number;
}

export async function salesSummary(
  query: Query,
  orgId: string,
  by: Grouping,
  { from, to }: Pick<OrderFilters, "from" | "to">,
  limit: number,
) {
  // Only fixed text from GROUPINGS goes into the SQL. Values stay in $1 to $4.
  const { label, group, order } = GROUPINGS[by];
  const source = `FROM orders o
     JOIN customers c USING (org_id, customer_id)
     JOIN order_items i USING (org_id, order_id)
     JOIN products p USING (org_id, product_id)
     WHERE o.org_id = $1
       AND ($2::date IS NULL OR o.order_date >= $2::date)
       AND ($3::date IS NULL OR o.order_date <= $3::date)`;
  const values = [orgId, from ?? null, to ?? null];
  const measures = `count(DISTINCT o.order_id)::int AS orders,
     coalesce(sum(i.quantity), 0)::int AS units, coalesce(sum(${LINE}), 0)::float8 AS revenue`;

  const rows = await query(
    `SELECT ${label} AS label, ${measures}, count(*) OVER ()::int AS groups
     ${source}
     GROUP BY ${group}
     ORDER BY ${order}
     LIMIT $4`,
    [...values, limit],
  );
  // Over the whole range, so the totals stay right when rows are cut off.
  const [totals] = await query(`SELECT ${measures} ${source}`, values);

  return {
    rows: rows.map(({ groups: _, ...row }) => row as unknown as Totals & { label: string }),
    groups: Number(rows[0]?.groups ?? 0),
    totals: (totals ?? { orders: 0, units: 0, revenue: 0 }) as unknown as Totals,
  };
}

export interface NewOrder {
  /** A customer's name or email, as stored. */
  customer: string;
  items: { product: string; quantity: number }[];
}

export interface SavedOrder {
  order_ref: string;
  order_date: string;
  customer: string;
  items: { product: string; quantity: number; unit_price: number }[];
  total: number;
}

const names = (rows: Record<string, unknown>[]) => rows.map((r) => String(r.name)).join("; ");

export interface Matched {
  customer: { id: number; name: string; email: string } | null;
  lines: { productId: number; product: string; quantity: number; unit_price: number }[];
}

/** Finds the customer and products by name, within one company. Reads only. */
export async function matchOrder(
  query: Query,
  orgId: string,
  { customer, items }: { customer?: string; items: NewOrder["items"] },
): Promise<Matched | { problem: string }> {
  let buyer: Matched["customer"] = null;
  if (customer !== undefined) {
    const customers = await query(
      `SELECT customer_id, name, email FROM customers
       WHERE org_id = $1 AND (lower(name) = lower($2) OR lower(email) = lower($2))
       LIMIT 2`,
      [orgId, customer],
    );
    if (customers.length > 1) {
      return { problem: `More than one customer is called "${customer}". Use the customer's email.` };
    }
    const found = customers[0];
    if (!found) {
      const known = await query(
        "SELECT name FROM customers WHERE org_id = $1 ORDER BY name LIMIT 30",
        [orgId],
      );
      if (!known.length) return { problem: "This company has no customers yet, so it can't take orders." };
      // The same words whether the name is unknown or belongs to another company.
      return { problem: `No customer matches "${customer}". Customers include: ${names(known)}.` };
    }
    buyer = { id: Number(found.customer_id), name: String(found.name), email: String(found.email) };
  }
  if (!items.length) return { customer: buyer, lines: [] };

  const wanted = items.map((item) => item.product.toLowerCase());
  if (new Set(wanted).size !== wanted.length) {
    return { problem: "A product is listed twice. List each product once, with its total quantity." };
  }
  const products = await query(
    `SELECT product_id, name, list_price::float8 AS price FROM products
     WHERE org_id = $1 AND lower(name) = ANY($2::text[])`,
    [orgId, wanted],
  );
  const lines = items.map((item) => ({
    item,
    found: products.find((p) => String(p.name).toLowerCase() === item.product.toLowerCase()),
  }));
  const unknown = lines.filter((line) => !line.found).map((line) => `"${line.item.product}"`);
  if (unknown.length) {
    const known = await query(
      "SELECT name FROM products WHERE org_id = $1 ORDER BY name LIMIT 40",
      [orgId],
    );
    return { problem: `No product matches ${unknown.join(", ")}. Products: ${names(known)}.` };
  }
  return {
    customer: buyer,
    lines: lines.map(({ item, found }) => ({
      productId: Number(found!.product_id),
      product: String(found!.name),
      quantity: item.quantity,
      unit_price: Number(found!.price),
    })),
  };
}

const sum = (items: SavedOrder["items"]) =>
  Math.round(items.reduce((total, l) => total + l.quantity * l.unit_price, 0) * 100) / 100;

/** The order already saved for a draft, if there is one. */
async function orderWhere(
  query: Query,
  orgId: string,
  column: "draft_id" | "idempotency_key",
  value: string,
): Promise<{ order: SavedOrder; hash: string | null } | null> {
  const rows = await query(
    `SELECT o.order_ref, o.order_date::text AS order_date, c.name AS customer,
            p.name AS product, i.quantity::int AS quantity, i.unit_price::float8 AS unit_price,
            o.request_hash
     FROM orders o
     JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
     JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
     JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
     WHERE o.org_id = $1 AND o.${column} = $2::${column === "draft_id" ? "uuid" : "text"}
     ORDER BY p.name`,
    [orgId, value],
  );
  if (!rows.length) return null;
  const items = rows.map((r) => ({ product: String(r.product), quantity: Number(r.quantity), unit_price: Number(r.unit_price) }));
  const [first] = rows;
  const order = { order_ref: String(first!.order_ref), order_date: String(first!.order_date), customer: String(first!.customer), items, total: sum(items) };
  return { order, hash: first!.request_hash === null ? null : String(first!.request_hash) };
}

const orderOfDraft = async (query: Query, orgId: string, draftId: string) =>
  (await orderWhere(query, orgId, "draft_id", draftId))?.order ?? null;

/** What an order is, whatever the capitals, spacing or order of its products. */
async function fingerprint({ customer, items }: NewOrder): Promise<string> {
  const lines = items.map((i) => [i.product.trim().toLowerCase(), i.quantity] as const).sort();
  const text = JSON.stringify([customer.trim().toLowerCase(), lines]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// One new order per company at a time. The lock ends with the transaction.
const lockOrders = (query: Query, orgId: string) =>
  query("SELECT pg_advisory_xact_lock(hashtextextended('orders:' || $1::text, 0))", [orgId]);

/**
 * Must run inside one transaction (forTenant does that). Everything is checked
 * before the first insert, and any error undoes the whole order. Given a draft's
 * id, a second call for the same draft returns the order already saved. The
 * same goes for an idempotency key, unless the key was used for another order.
 */
export async function createOrder(
  query: Query,
  orgId: string,
  userId: string,
  { customer, items }: NewOrder,
  draftId: string | null = null,
  idempotencyKey: string | null = null,
): Promise<{ order: SavedOrder } | { problem: string }> {
  const hash = idempotencyKey ? await fingerprint({ customer, items }) : null;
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
      return { order: earlier.order };
    }
  }
  if (draftId) {
    // Locked first, so a second submit waits and then sees the first one's order.
    await lockOrders(query, orgId);
    const saved = await orderOfDraft(query, orgId, draftId);
    if (saved) return { order: saved };
  }
  const matched = await matchOrder(query, orgId, { customer, items });
  if ("problem" in matched) return matched;
  const buyer = matched.customer!;

  // Held so two orders can't take the same number.
  await lockOrders(query, orgId);
  const [inserted] = await query(
    `INSERT INTO orders (org_id, customer_id, order_ref, order_date, created_by, draft_id, idempotency_key, request_hash)
     SELECT $1::text, $2::int,
            'SO-' || (coalesce(max(substring(order_ref FROM '^SO-([0-9]{1,9})$')::int), 1000) + 1),
            (now() AT TIME ZONE 'utc')::date, $3::text, $4::uuid, $5::text, $6::text
     FROM orders WHERE org_id = $1::text
     RETURNING order_id, order_ref, order_date::text AS order_date`,
    [orgId, buyer.id, userId, draftId, idempotencyKey, hash],
  );
  for (const line of matched.lines) {
    // The price is copied from the catalog here. The caller never sends one.
    await query(
      `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
       SELECT org_id, $2::int, product_id, $4::int, list_price
       FROM products WHERE org_id = $1 AND product_id = $3::int`,
      [orgId, inserted!.order_id, line.productId, line.quantity],
    );
  }

  const saved = matched.lines.map(({ product, quantity, unit_price }) => ({ product, quantity, unit_price }));
  const order = {
    order_ref: String(inserted!.order_ref),
    order_date: String(inserted!.order_date),
    customer: buyer.name,
    items: saved,
    total: sum(saved),
  };
  // In this transaction: no order without its event, and no event without its order.
  await recordOrderEvents(query, orgId, userId, order);
  return { order };
}

/** The most customers or products the order form lists. */
export const FORM_LIMIT = 200;

export interface FormOptions {
  customers: { name: string; email: string; city: string }[];
  products: { name: string; price: number }[];
  /** True when a list was cut off at FORM_LIMIT. */
  cut: boolean;
}

/** What the order form needs to fill its lists. Reads only. */
export async function orderFormOptions(query: Query, orgId: string): Promise<FormOptions> {
  const customers = await query(
    "SELECT name, email, city FROM customers WHERE org_id = $1 ORDER BY name, email LIMIT $2",
    [orgId, FORM_LIMIT + 1],
  );
  const products = await query(
    "SELECT name, list_price::float8 AS price FROM products WHERE org_id = $1 ORDER BY name LIMIT $2",
    [orgId, FORM_LIMIT + 1],
  );
  return {
    customers: customers.slice(0, FORM_LIMIT) as unknown as FormOptions["customers"],
    products: products.slice(0, FORM_LIMIT) as unknown as FormOptions["products"],
    cut: customers.length > FORM_LIMIT || products.length > FORM_LIMIT,
  };
}
