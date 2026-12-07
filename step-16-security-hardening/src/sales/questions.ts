// The ten business questions. Each is fixed SQL that we wrote and reviewed. The
// model only picks a name. $1 is the company, taken from the verified sign-in.
import type { Query } from "../db";

// What one order line is worth: the quantity times the price paid.
export const LINE = "i.quantity * i.unit_price";
export const REVENUE = `sum(${LINE})::float8`;

export const QUESTIONS = {
  monthly_revenue: {
    asks: "Revenue and number of orders in each month, newest first.",
    sql: `
      SELECT to_char(o.order_date, 'YYYY-MM') AS month,
             count(DISTINCT o.order_id)::int AS orders, ${REVENUE} AS revenue
      FROM orders o
      JOIN order_items i USING (org_id, order_id)
      WHERE o.org_id = $1
      GROUP BY 1
      ORDER BY 1 DESC
      LIMIT 24`,
  },
  average_order_value: {
    asks: "Number of orders, total revenue and the average value of one order.",
    sql: `
      SELECT count(DISTINCT i.order_id)::int AS orders, ${REVENUE} AS revenue,
             round(sum(${LINE}) / count(DISTINCT i.order_id), 2)::float8 AS average_order_value
      FROM order_items i
      WHERE i.org_id = $1
      HAVING count(*) > 0`,
  },
  top_products: {
    asks: "The 10 products that earned the most.",
    sql: `
      SELECT p.name AS product, sum(i.quantity)::int AS units, ${REVENUE} AS revenue
      FROM order_items i
      JOIN products p USING (org_id, product_id)
      WHERE i.org_id = $1
      GROUP BY p.product_id, p.name
      ORDER BY revenue DESC, product
      LIMIT 10`,
  },
  slowest_products: {
    asks: "The 10 products with the fewest units sold, including products never sold.",
    sql: `
      SELECT p.name AS product, coalesce(sum(i.quantity), 0)::int AS units
      FROM products p
      LEFT JOIN order_items i USING (org_id, product_id)
      WHERE p.org_id = $1
      GROUP BY p.product_id, p.name
      ORDER BY units, product
      LIMIT 10`,
  },
  revenue_by_category: {
    asks: "Units and revenue for each product category.",
    sql: `
      SELECT k.name AS category, sum(i.quantity)::int AS units, ${REVENUE} AS revenue
      FROM order_items i
      JOIN products p USING (org_id, product_id)
      JOIN categories k USING (org_id, category_id)
      WHERE i.org_id = $1
      GROUP BY k.category_id, k.name
      ORDER BY revenue DESC, category`,
  },
  price_changes: {
    asks: "Products that were sold at more than one price, with today's catalog price.",
    sql: `
      SELECT p.name AS product, min(i.unit_price)::float8 AS lowest_paid,
             max(i.unit_price)::float8 AS highest_paid, p.list_price::float8 AS list_price_now
      FROM order_items i
      JOIN products p USING (org_id, product_id)
      WHERE i.org_id = $1
      GROUP BY p.product_id, p.name, p.list_price
      HAVING count(DISTINCT i.unit_price) > 1
      ORDER BY product
      LIMIT 20`,
  },
  best_customers: {
    asks: "The 10 customers who have spent the most over all time.",
    sql: `
      SELECT c.name AS customer, c.city, count(DISTINCT o.order_id)::int AS orders,
             ${REVENUE} AS revenue
      FROM customers c
      JOIN orders o USING (org_id, customer_id)
      JOIN order_items i USING (org_id, order_id)
      WHERE c.org_id = $1
      GROUP BY c.customer_id, c.name, c.city
      ORDER BY revenue DESC, customer
      LIMIT 10`,
  },
  best_customers_latest_month: {
    asks: "Who bought the most in the most recent month that has sales ('last month').",
    sql: `
      WITH latest AS (
        SELECT date_trunc('month', max(order_date)) AS month FROM orders WHERE org_id = $1
      )
      SELECT to_char(latest.month, 'YYYY-MM') AS month, c.name AS customer, c.city,
             count(DISTINCT o.order_id)::int AS orders, ${REVENUE} AS revenue
      FROM latest
      JOIN orders o ON o.org_id = $1 AND o.order_date >= latest.month
      JOIN customers c USING (org_id, customer_id)
      JOIN order_items i USING (org_id, order_id)
      GROUP BY latest.month, c.customer_id, c.name, c.city
      ORDER BY revenue DESC, customer
      LIMIT 10`,
  },
  quiet_customers: {
    asks: "The 10 customers who have gone longest without ordering.",
    sql: `
      SELECT c.name AS customer, c.city, max(o.order_date)::text AS last_order,
             ((SELECT max(order_date) FROM orders WHERE org_id = $1) - max(o.order_date))::int
               AS days_before_newest_sale
      FROM customers c
      JOIN orders o USING (org_id, customer_id)
      WHERE c.org_id = $1
      GROUP BY c.customer_id, c.name, c.city
      ORDER BY max(o.order_date), customer
      LIMIT 10`,
  },
  revenue_by_city: {
    asks: "Customers and revenue for each city.",
    sql: `
      SELECT c.city, count(DISTINCT c.customer_id)::int AS customers, ${REVENUE} AS revenue
      FROM customers c
      JOIN orders o USING (org_id, customer_id)
      JOIN order_items i USING (org_id, order_id)
      WHERE c.org_id = $1
      GROUP BY c.city
      ORDER BY revenue DESC, c.city
      LIMIT 20`,
  },
} as const;

export type QuestionName = keyof typeof QUESTIONS;
export const QUESTION_NAMES = Object.keys(QUESTIONS) as [QuestionName, ...QuestionName[]];

export type Row = Record<string, string | number | null>;

export async function answerQuestion(query: Query, orgId: string, name: QuestionName) {
  return (await query(QUESTIONS[name].sql, [orgId])) as Row[];
}
