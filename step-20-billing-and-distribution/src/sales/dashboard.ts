// The numbers behind the dashboard and the forecast. Every query runs in the
// company's own transaction (the caller hands in its query function) and names
// the company in its WHERE clause as well, like the other sales queries.
import type { Query } from "../db";
import { salesSummary, type Totals } from "./orders";
import { LINE } from "./questions";

export const PERIOD_NAMES = ["this_month", "last_month", "this_quarter", "last_quarter", "this_year", "last_year"] as const;
export type PeriodName = (typeof PERIOD_NAMES)[number];

const LABELS: Record<PeriodName, string> = {
  this_month: "This month",
  last_month: "Last month",
  this_quarter: "This quarter",
  last_quarter: "Last quarter",
  this_year: "This financial year",
  last_year: "Last financial year",
};

export interface Range {
  from: string;
  to: string;
}
export interface Period extends Range {
  name: string;
  previous: Range;
  /** Whole months the period covers, for scaling a monthly target. */
  months: number;
}

// Dates are handled as UTC calendar days, as YYYY-MM-DD.
const day = (date: Date) => date.toISOString().slice(0, 10);
const monthStart = (year: number, month: number) => new Date(Date.UTC(year, month, 1));
/** The last day of the month that starts `months` after the given start. */
const endAfter = (start: Date, months: number) =>
  new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + months, 0));
const shift = (start: Date, months: number) => monthStart(start.getUTCFullYear(), start.getUTCMonth() + months);

/**
 * The dates of a named period, and of the period before it to compare with.
 * Quarters and years follow the company's financial year, which starts in
 * `fiscalStart` (1 is January), so with a July start, Q1 is July to September.
 * A period still running ("this ...") runs only to today, and is compared with
 * the same number of days at the start of the period before, so half a year is
 * never measured against a whole one.
 */
export function periodRange(name: PeriodName, today: Date, fiscalStart: number): Period {
  const thisMonth = monthStart(today.getUTCFullYear(), today.getUTCMonth());
  // How far this month is into the financial year: 0 to 11.
  const intoYear = (today.getUTCMonth() - (fiscalStart - 1) + 12) % 12;
  const length = name.endsWith("month") ? 1 : name.endsWith("quarter") ? 3 : 12;
  const current =
    length === 1 ? thisMonth : length === 3 ? shift(thisMonth, -(intoYear % 3)) : shift(thisMonth, -intoYear);
  const start = name.startsWith("last") ? shift(current, -length) : current;
  const before = shift(start, -length);
  const end = endAfter(start, length);
  const beforeEnd = endAfter(before, length);

  if (name.startsWith("this")) {
    const sofar = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
    const days = Math.round((sofar.getTime() - start.getTime()) / 86_400_000);
    const sameDay = new Date(Math.min(before.getTime() + days * 86_400_000, beforeEnd.getTime()));
    return {
      name: `${LABELS[name]} so far`,
      from: day(start),
      to: day(sofar),
      previous: { from: day(before), to: day(sameDay) },
      // The months started so far, for the target.
      months: (sofar.getUTCFullYear() - start.getUTCFullYear()) * 12 + sofar.getUTCMonth() - start.getUTCMonth() + 1,
    };
  }
  return {
    name: LABELS[name],
    from: day(start),
    to: day(end),
    previous: { from: day(before), to: day(beforeEnd) },
    months: length,
  };
}

/** A period the user gave as dates, compared with the same number of days before it. */
export function customRange(from: string, to: string): Period {
  const [start, end] = [new Date(`${from}T00:00:00Z`), new Date(`${to}T00:00:00Z`)];
  const days = Math.round((end.getTime() - start.getTime()) / 86_400_000) + 1;
  const previousEnd = new Date(start.getTime() - 86_400_000);
  const previousStart = new Date(previousEnd.getTime() - (days - 1) * 86_400_000);
  return {
    name: `${from} to ${to}`,
    from,
    to,
    previous: { from: day(previousStart), to: day(previousEnd) },
    months: Math.max(1, Math.round(days / 30.44)),
  };
}

export interface MonthlyTargets {
  revenue: number | null;
  orders: number | null;
}

const withAverage = (totals: Totals) => ({
  ...totals,
  average_order: totals.orders ? Math.round((totals.revenue / totals.orders) * 100) / 100 : 0,
});

export async function salesDashboard(query: Query, orgId: string, period: Period, targets: MonthlyTargets) {
  const range = { from: period.from, to: period.to };
  // Three small summaries in one transaction: by month, then the top five of each.
  const months = await salesSummary(query, orgId, "month", range, 24);
  const products = await salesSummary(query, orgId, "product", range, 5);
  const customers = await salesSummary(query, orgId, "customer", range, 5);
  const before = await salesSummary(query, orgId, "month", period.previous, 1);
  const scale = (monthly: number | null) => (monthly === null ? null : monthly * period.months);
  return {
    period: { name: period.name, from: period.from, to: period.to },
    previous: period.previous,
    totals: withAverage(months.totals),
    previous_totals: withAverage(before.totals),
    targets: { revenue: scale(targets.revenue), orders: scale(targets.orders) },
    // Newest first from the summary; a chart over time reads oldest first.
    months: [...months.rows].reverse(),
    top_products: products.rows,
    top_customers: customers.rows,
  };
}

/** Months fitted on, and the fewest that make a trend worth showing. */
const HISTORY = 12;
export const MIN_MONTHS = 6;

const monthKey = (date: Date) => date.toISOString().slice(0, 7);

/** A straight line through the points by least squares: value = a + b × index. */
function fit(values: number[]) {
  const n = values.length;
  const meanX = (n - 1) / 2;
  const meanY = values.reduce((s, v) => s + v, 0) / n;
  let top = 0;
  let bottom = 0;
  values.forEach((v, x) => {
    top += (x - meanX) * (v - meanY);
    bottom += (x - meanX) ** 2;
  });
  const slope = bottom ? top / bottom : 0;
  const start = meanY - slope * meanX;
  // How far the real months were from the line, on average (root mean square).
  const spread = Math.sqrt(values.reduce((s, v, x) => s + (v - (start + slope * x)) ** 2, 0) / n);
  return { at: (x: number) => start + slope * x, spread };
}

const money = (value: number) => Math.round(Math.max(0, value) * 100) / 100;

/** Whole months from one month's start to another's. */
const monthsBetween = (from: Date, to: Date) =>
  (to.getUTCFullYear() - from.getUTCFullYear()) * 12 + to.getUTCMonth() - from.getUTCMonth();

/**
 * The coming months if the recent trend holds: a straight line through the last
 * twelve finished months that have sales. The range is the line plus or minus
 * how far the real months strayed from it. The estimate always starts next
 * month, however long ago the last sale was; this month, not finished yet, is
 * given apart, with its sales so far. Null when there is too little data.
 */
export async function salesForecast(query: Query, orgId: string, today: Date, ahead: number) {
  const current = monthStart(today.getUTCFullYear(), today.getUTCMonth());
  // The newest finished month with sales. An order dated in the future is ignored.
  const [latest] = await query(
    `SELECT max(order_date)::text AS last FROM orders WHERE org_id = $1 AND order_date < $2::date`,
    [orgId, day(current)],
  );
  if (!latest?.last) return null;
  const lastDate = new Date(`${String(latest.last)}T00:00:00Z`);
  const end = monthStart(lastDate.getUTCFullYear(), lastDate.getUTCMonth());
  const start = shift(end, -(HISTORY - 1));

  const rows = await query(
    `SELECT to_char(o.order_date, 'YYYY-MM') AS month, count(DISTINCT o.order_id)::int AS orders,
            coalesce(sum(${LINE}), 0)::float8 AS revenue
     FROM orders o JOIN order_items i USING (org_id, order_id)
     WHERE o.org_id = $1 AND o.order_date >= $2::date AND o.order_date <= $3::date
     GROUP BY 1`,
    [orgId, day(start), day(endAfter(end, 1))],
  );
  const found = new Map(rows.map((r) => [String(r.month), { revenue: Number(r.revenue), orders: Number(r.orders) }]));
  // Every month in the window, with 0 for a month without sales.
  const history = Array.from({ length: HISTORY }, (_, i) => {
    const month = monthKey(shift(start, i));
    return { month, ...(found.get(month) ?? { revenue: 0, orders: 0 }) };
  });
  // Months before the first sale don't count: the company wasn't selling yet.
  const first = history.findIndex((m) => m.orders > 0);
  const used = history.slice(first);
  if (first < 0 || used.length < MIN_MONTHS) return { too_little: true as const, months: Math.max(0, used.length) };

  const revenue = fit(used.map((m) => m.revenue));
  const orders = fit(used.map((m) => m.orders));
  // Where a month sits on the line: the last fitted month is used.length - 1.
  const xOf = (month: Date) => used.length - 1 + monthsBetween(end, month);
  const forecast = Array.from({ length: ahead }, (_, i) => {
    const month = shift(current, i + 1);
    const x = xOf(month);
    const value = revenue.at(x);
    return {
      month: monthKey(month),
      revenue: money(value),
      low: money(value - revenue.spread),
      high: money(value + revenue.spread),
      orders: Math.max(0, Math.round(orders.at(x))),
    };
  });
  const sum = (key: "revenue" | "low" | "high" | "orders") => forecast.reduce((s, m) => s + m[key], 0);

  // This month: what is already sold, beside the line's estimate for the whole month.
  const [soFar] = await query(
    `SELECT count(DISTINCT o.order_id)::int AS orders, coalesce(sum(${LINE}), 0)::float8 AS revenue
     FROM orders o JOIN order_items i USING (org_id, order_id)
     WHERE o.org_id = $1 AND o.order_date >= $2::date AND o.order_date <= $3::date`,
    [orgId, day(current), day(today)],
  );
  const thisMonth = {
    month: monthKey(current),
    revenue_so_far: money(Number(soFar?.revenue ?? 0)),
    orders_so_far: Number(soFar?.orders ?? 0),
    estimate: money(revenue.at(xOf(current))),
  };
  return {
    too_little: false as const,
    method: `A straight-line trend through the ${used.length} finished months from ${used[0]!.month} to ${used[used.length - 1]!.month}. The range is how far those months were from the line on average. It starts next month, ${forecast[0]!.month}. It can't see seasons or one-off orders.`,
    history: used,
    this_month: thisMonth,
    forecast,
    total: { revenue: money(sum("revenue")), low: money(sum("low")), high: money(sum("high")), orders: sum("orders") },
  };
}
