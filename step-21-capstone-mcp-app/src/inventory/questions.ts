// Ready-made inventory reports. Each is fixed SQL that we wrote and reviewed. The
// model only picks a name. $1 is the company, taken from the verified sign-in.
import type { Query } from "../db";

const ON_HAND = `coalesce((SELECT sum(m.quantity) FROM stock_movements m
                           WHERE m.org_id = p.org_id AND m.product_id = p.product_id), 0)::int`;

export const QUESTIONS = {
  stock_value_by_category: {
    asks: "Units on hand and what they cost, for each category, most valuable first.",
    sql: `
      SELECT k.name AS category, sum(h.on_hand)::int AS units, sum(h.on_hand * p.unit_cost)::float8 AS value
      FROM products p
      JOIN categories k ON k.org_id = p.org_id AND k.category_id = p.category_id
      CROSS JOIN LATERAL (SELECT ${ON_HAND} AS on_hand) h
      WHERE p.org_id = $1
      GROUP BY k.category_id, k.name
      ORDER BY value DESC, category`,
  },
  products_out_of_stock: {
    asks: "Products with nothing on hand.",
    sql: `
      SELECT p.sku, p.name AS product, s.name AS supplier
      FROM products p
      JOIN suppliers s ON s.org_id = p.org_id AND s.supplier_id = p.supplier_id
      WHERE p.org_id = $1 AND ${ON_HAND} = 0
      ORDER BY product`,
  },
  fastest_moving: {
    asks: "The 10 products with the most units sold in the last 30 days.",
    sql: `
      SELECT p.sku, p.name AS product, (-sum(m.quantity))::int AS units_sold
      FROM stock_movements m
      JOIN products p ON p.org_id = m.org_id AND p.product_id = m.product_id
      WHERE m.org_id = $1 AND m.reason = 'sale' AND m.moved_at >= now() - interval '30 days'
      GROUP BY p.product_id, p.sku, p.name
      ORDER BY units_sold DESC, product
      LIMIT 10`,
  },
  slowest_moving: {
    asks: "The 10 products with the fewest units sold in the last 30 days, including products that sold none.",
    sql: `
      SELECT p.sku, p.name AS product, coalesce(-sum(m.quantity) FILTER (WHERE m.reason = 'sale' AND m.moved_at >= now() - interval '30 days'), 0)::int AS units_sold
      FROM products p
      LEFT JOIN stock_movements m ON m.org_id = p.org_id AND m.product_id = p.product_id
      WHERE p.org_id = $1
      GROUP BY p.product_id, p.sku, p.name
      ORDER BY units_sold, product
      LIMIT 10`,
  },
  open_orders_by_supplier: {
    asks: "Purchase orders still on their way (waiting for approval, approved or sent), with their value, for each supplier.",
    sql: `
      SELECT s.name AS supplier, count(DISTINCT o.po_id)::int AS orders, sum(l.quantity * l.unit_cost)::float8 AS value
      FROM purchase_orders o
      JOIN suppliers s ON s.org_id = o.org_id AND s.supplier_id = o.supplier_id
      JOIN purchase_order_lines l ON l.org_id = o.org_id AND l.po_id = o.po_id
      WHERE o.org_id = $1 AND o.status IN ('pending_approval', 'approved', 'sent')
      GROUP BY s.supplier_id, s.name
      ORDER BY value DESC, supplier`,
  },
  late_deliveries: {
    asks: "Sent orders whose delivery is later than the supplier's lead time allows.",
    sql: `
      SELECT o.po_ref, s.name AS supplier, o.sent_at::date::text AS sent,
             (o.sent_at::date + s.lead_days)::text AS expected,
             (now()::date - (o.sent_at::date + s.lead_days))::int AS days_late
      FROM purchase_orders o
      JOIN suppliers s ON s.org_id = o.org_id AND s.supplier_id = o.supplier_id
      WHERE o.org_id = $1 AND o.status = 'sent' AND o.sent_at::date + s.lead_days < now()::date
      ORDER BY days_late DESC, o.po_ref`,
  },
  cost_changes: {
    asks: "Products bought at a different cost than today's unit cost, with the lowest and highest cost paid.",
    sql: `
      SELECT p.sku, p.name AS product, min(l.unit_cost)::float8 AS lowest_paid,
             max(l.unit_cost)::float8 AS highest_paid, p.unit_cost::float8 AS unit_cost_now
      FROM purchase_order_lines l
      JOIN products p ON p.org_id = l.org_id AND p.product_id = l.product_id
      WHERE l.org_id = $1
      GROUP BY p.product_id, p.sku, p.name, p.unit_cost
      HAVING count(DISTINCT l.unit_cost) > 1 OR max(l.unit_cost) <> p.unit_cost
      ORDER BY product
      LIMIT 20`,
  },
  supplier_lead_times: {
    asks: "Each supplier's lead time and how many products it supplies.",
    sql: `
      SELECT s.name AS supplier, s.city, s.lead_days, count(p.product_id)::int AS products
      FROM suppliers s
      LEFT JOIN products p ON p.org_id = s.org_id AND p.supplier_id = s.supplier_id
      WHERE s.org_id = $1
      GROUP BY s.supplier_id, s.name, s.city, s.lead_days
      ORDER BY s.lead_days, supplier`,
  },
} as const;

export type QuestionName = keyof typeof QUESTIONS;
export const QUESTION_NAMES = Object.keys(QUESTIONS) as [QuestionName, ...QuestionName[]];

export type Row = Record<string, string | number | null>;

export async function answerQuestion(query: Query, orgId: string, name: QuestionName) {
  return (await query(QUESTIONS[name].sql, [orgId])) as Row[];
}
