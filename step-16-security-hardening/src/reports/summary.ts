// The arithmetic of a report: a page of order lines becomes subtotals, and the
// pages' subtotals become the report. Money is counted in whole cents, so adding
// it up can't drift.
import { z } from "zod";

export interface Line {
  order_id: number;
  month: string;
  customer_id: number;
  customer: string;
  /** Null for an order with no lines. */
  product_id: number | null;
  product: string | null;
  quantity: number;
  cents: number;
}

interface Total {
  name: string;
  orders: number;
  units: number;
  cents: number;
}
type Totals = Record<string, Total>;

/** What one page's step saves. */
export interface PageTotals {
  orders: number;
  months: Totals;
  customers: Totals;
  products: Totals;
}

function add(totals: Totals, key: string, more: Total): void {
  const total = (totals[key] ??= { name: more.name, orders: 0, units: 0, cents: 0 });
  total.orders += more.orders;
  total.units += more.units;
  total.cents += more.cents;
}

export function totalsOf(lines: Line[]): PageTotals {
  const page: PageTotals = { orders: 0, months: {}, customers: {}, products: {} };
  const seen = new Set<number>();
  for (const line of lines) {
    // An order counts once, however many lines it has.
    const orders = seen.has(line.order_id) ? 0 : 1;
    seen.add(line.order_id);
    page.orders += orders;
    const amount = { units: line.quantity, cents: line.cents };
    add(page.months, line.month, { name: line.month, orders, ...amount });
    add(page.customers, String(line.customer_id), { name: line.customer, orders, ...amount });
    if (line.product_id !== null) {
      add(page.products, String(line.product_id), { name: line.product!, orders: 0, ...amount });
    }
  }
  return page;
}

export const summarySchema = z.object({
  year: z.number(),
  /** The last year, only when the report covers more than one. */
  to_year: z.number().optional(),
  orders: z.number(),
  units: z.number(),
  revenue: z.number(),
  months: z.array(z.object({ month: z.string(), orders: z.number(), revenue: z.number() })),
  top_products: z.array(z.object({ product: z.string(), units: z.number(), revenue: z.number() })),
  top_customers: z.array(z.object({ customer: z.string(), orders: z.number(), revenue: z.number() })),
});
export type Summary = z.infer<typeof summarySchema>;

const TOP = 10;
const money = (cents: number) => cents / 100;
const best = (totals: Totals) =>
  Object.values(totals)
    .sort((a, b) => b.cents - a.cents || a.name.localeCompare(b.name))
    .slice(0, TOP);

export function summarise(year: number, pages: PageTotals[], toYear?: number): Summary {
  const all: PageTotals = { orders: 0, months: {}, customers: {}, products: {} };
  for (const page of pages) {
    all.orders += page.orders;
    for (const part of ["months", "customers", "products"] as const) {
      for (const [key, total] of Object.entries(page[part])) add(all[part], key, total);
    }
  }
  const months = Object.values(all.months).sort((a, b) => a.name.localeCompare(b.name));
  return {
    year,
    ...(toYear ? { to_year: toYear } : {}),
    orders: all.orders,
    units: months.reduce((sum, m) => sum + m.units, 0),
    revenue: money(months.reduce((sum, m) => sum + m.cents, 0)),
    months: months.map((m) => ({ month: m.name, orders: m.orders, revenue: money(m.cents) })),
    top_products: best(all.products).map((p) => ({ product: p.name, units: p.units, revenue: money(p.cents) })),
    top_customers: best(all.customers).map((c) => ({ customer: c.name, orders: c.orders, revenue: money(c.cents) })),
  };
}
