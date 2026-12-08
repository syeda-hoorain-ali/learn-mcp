// The dashboard and the forecast: the period dates, and that their numbers agree
// with the summaries they are built from, on the sample company's real SQL.
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inCompany, type Query } from "../../src/db";
import { customRange, periodRange, salesForecast } from "../../src/sales/dashboard";
import { applyMigrations } from "../../scripts/lib/migrate";
import { MIGRATIONS, runnerFor } from "./database";
import { toolsFor } from "./tools";

const db = new PGlite({ extensions: { vector } });
const query: Query = async (sql, values) => (await db.query<Record<string, unknown>>(sql, values)).rows;
const call = toolsFor("demo", (run) => inCompany(query, "demo", run));

beforeAll(async () => {
  await applyMigrations(runnerFor(db), MIGRATIONS);
  await db.exec("SET ROLE app_connector");
});
afterAll(() => db.close());

const on = (date: string) => new Date(`${date}T12:00:00Z`);

describe("periodRange", () => {
  it("follows a July financial year for quarters and years", () => {
    const today = on("2026-12-08");
    expect(periodRange("last_quarter", today, 7)).toMatchObject({ previous: { from: "2026-04-01", to: "2026-06-30" } });
    expect(periodRange("last_quarter", today, 7)).toMatchObject({ from: "2026-07-01", to: "2026-09-30", months: 3 });
    expect(periodRange("last_year", today, 7)).toMatchObject({ from: "2025-07-01", to: "2026-06-30", months: 12 });
  });

  it("runs a period still going only to today, against the same days of the one before", () => {
    const today = on("2026-12-08");
    expect(periodRange("this_quarter", today, 7)).toMatchObject({ from: "2026-10-01", to: "2026-12-08", previous: { from: "2026-07-01", to: "2026-09-07" }, months: 3 });
    expect(periodRange("this_year", today, 7)).toMatchObject({ from: "2026-07-01", to: "2026-12-08", previous: { from: "2025-07-01", to: "2025-12-08" }, months: 6 });
    expect(periodRange("this_month", today, 7)).toMatchObject({ name: "This month so far", previous: { from: "2026-11-01", to: "2026-11-08" }, months: 1 });
    // 31 March: the same day of February doesn't exist, so it stops at the 28th.
    expect(periodRange("this_month", on("2026-03-31"), 1)).toMatchObject({ previous: { from: "2026-02-01", to: "2026-02-28" } });
  });

  it("gives other quarters for a year that starts in another month", () => {
    // February start: quarters begin in February, May, August and November.
    expect(periodRange("this_quarter", on("2026-12-08"), 2)).toMatchObject({ from: "2026-11-01", to: "2026-12-08" });
    expect(periodRange("last_year", on("2026-01-15"), 2)).toMatchObject({ from: "2024-02-01", to: "2025-01-31" });
  });

  it("handles months across a year end and of different lengths", () => {
    expect(periodRange("last_month", on("2026-01-10"), 1)).toMatchObject({ from: "2025-12-01", to: "2025-12-31", previous: { from: "2025-11-01", to: "2025-11-30" } });
    expect(periodRange("last_month", on("2028-03-03"), 1)).toMatchObject({ from: "2028-02-01", to: "2028-02-29" });
  });

  it("compares dates the user gave with the same number of days before", () => {
    expect(customRange("2026-03-01", "2026-03-31")).toMatchObject({ previous: { from: "2026-01-29", to: "2026-02-28" }, months: 1 });
  });
});

describe("show_sales_dashboard", () => {
  const range = { from: "2026-01-01", to: "2026-06-30" };

  it("agrees with get_sales_summary for the same dates", async () => {
    const { structuredContent: board } = await call("show_sales_dashboard", range);
    const { structuredContent: summary } = await call("get_sales_summary", { group_by: "month", ...range });
    expect(board.totals).toMatchObject(summary.totals);
    expect(board.totals.average_order).toBeCloseTo(summary.totals.revenue / summary.totals.orders, 2);
    // Oldest month first, and the months add up to the whole.
    expect(board.months.map((m: { label: string }) => m.label)).toEqual(["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06"]);
    expect(board.months.reduce((s: number, m: { orders: number }) => s + m.orders, 0)).toBe(board.totals.orders);
    expect(board.top_products.length).toBeLessThanOrEqual(5);
    expect(board.top_customers.length).toBeLessThanOrEqual(5);
  });

  it("compares with the period before, and says when no target is set", async () => {
    const { structuredContent: board } = await call("show_sales_dashboard", range);
    const { structuredContent: before } = await call("get_sales_summary", { group_by: "month", from: board.previous.from, to: board.previous.to });
    expect(board.previous_totals).toMatchObject(before.totals);
    expect(board.targets).toEqual({ revenue: null, orders: null });
    expect(board.currency).toMatch(/^[A-Z]{3}$/);
  });

  it("refuses half a date range and dates the wrong way round", async () => {
    expect((await call("show_sales_dashboard", { from: "2026-01-01" })).isError).toBe(true);
    expect((await call("show_sales_dashboard", { from: "2026-06-01", to: "2026-01-01" })).isError).toBe(true);
  });
});

describe("get_sales_forecast", () => {
  it("projects from the last twelve finished months, with a range around each month", async () => {
    const { structuredContent: forecast, isError } = await call("get_sales_forecast", { months: 3 });
    expect(isError).toBeFalsy();
    expect(forecast.history).toHaveLength(12);
    expect(forecast.forecast).toHaveLength(3);
    for (const month of forecast.forecast) {
      expect(month.low).toBeLessThanOrEqual(month.revenue);
      expect(month.revenue).toBeLessThanOrEqual(month.high);
    }
    // The first estimate is next month, and this month is given apart.
    const now = new Date();
    const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    expect(forecast.forecast[0].month).toBe(next.toISOString().slice(0, 7));
    expect(forecast.this_month.month).toBe(now.toISOString().slice(0, 7));
    expect(forecast.total.revenue).toBeCloseTo(forecast.forecast.reduce((s: number, m: { revenue: number }) => s + m.revenue, 0), 1);
  });

  it("starts next month, not the month after the last sale, and counts this month's sales so far", async () => {
    const at = (date: string) => inCompany(query, "demo", (q) => salesForecast(q, "demo", on(date), 3));
    const latest = await at("2099-01-01");
    if (!latest || latest.too_little) throw new Error("the demo company should have a forecast");
    const lastSale = latest.history.at(-1)!.month;
    // A year after the last sale, the estimate still starts next month.
    const lastMonth = new Date(`${lastSale}-01T00:00:00Z`);
    const later = new Date(Date.UTC(lastMonth.getUTCFullYear() + 1, lastMonth.getUTCMonth(), 15));
    const found = await at(later.toISOString().slice(0, 10));
    if (!found || found.too_little) throw new Error("expected a forecast");
    const next = new Date(Date.UTC(later.getUTCFullYear(), later.getUTCMonth() + 1, 1)).toISOString().slice(0, 7);
    expect(found.forecast.map((m) => m.month)[0]).toBe(next);
    expect(found.this_month).toMatchObject({ month: later.toISOString().slice(0, 7), revenue_so_far: 0, orders_so_far: 0 });
    // The last sale's own month, taken as "today", counts its sales so far.
    const during = await at(`${lastSale}-28`);
    if (!during || during.too_little) throw new Error("expected a forecast");
    expect(during.this_month.month).toBe(lastSale);
    expect(during.this_month.orders_so_far).toBeGreaterThan(0);
  });

  it("refuses, and says why, for a company with too little history", async () => {
    const empty = toolsFor("nobody", (run) => inCompany(query, "nobody", run));
    const result = await empty("get_sales_forecast", {});
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("enough sales history");
  });
});
