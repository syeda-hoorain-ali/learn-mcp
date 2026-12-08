// The report's SQL and arithmetic, run as the connector role inside a company's
// transaction, as on the deployed server.
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inCompany, type Query } from "../../src/db";
import { createReport, endReport, findReport, newestOrder, orderPage, publish, saveSummary } from "../../src/reports/store";
import { summarise, totalsOf, type PageTotals } from "../../src/reports/summary";
import { applyMigrations } from "../../scripts/lib/migrate";
import { MIGRATIONS, runnerFor } from "./database";
import { RIVAL } from "./tools";

const db = new PGlite({ extensions: { vector } });
const query: Query = async (sql, values) =>
  (await db.query<Record<string, unknown>>(sql, values)).rows;
const as = <R>(org: string, run: (q: Query) => Promise<R>) => inCompany(query, org, run);

let year: number;
beforeAll(async () => {
  await applyMigrations(runnerFor(db), MIGRATIONS);
  await db.exec(RIVAL);
  await db.exec("SET ROLE app_connector");
  await as("demo", async (q) => {
    const [found] = await q(
      `SELECT extract(year FROM order_date)::int AS year FROM orders WHERE org_id = 'demo'
       GROUP BY 1 ORDER BY count(*) DESC LIMIT 1`,
    );
    year = Number(found!.year);
  });
});
afterAll(() => db.close());

async function read(size: number) {
  return as("demo", async (q) => {
    const upTo = await newestOrder(q, "demo");
    const pages: PageTotals[] = [];
    for (let after = 0; ; ) {
      const lines = await orderPage(q, "demo", { year, after, upTo, size });
      const totals = totalsOf(lines);
      pages.push(totals);
      if (totals.orders < size) return { pages, summary: summarise(year, pages) };
      after = lines.at(-1)!.order_id;
    }
  });
}

describe("reading a year in pages", () => {
  it("adds up to the same report whatever the page size", async () => {
    const small = await read(7);
    const whole = await read(100_000);
    expect(small.pages.length).toBeGreaterThan(1);
    expect(small.summary).toEqual(whole.summary);
  });

  it("matches what the database adds up itself", async () => {
    const { summary } = await read(10);
    const [found] = await as("demo", (q) =>
      q(
        `SELECT count(DISTINCT o.order_id)::int AS orders, sum(i.quantity)::int AS units,
                sum(i.quantity * i.unit_price)::float8 AS revenue
         FROM orders o JOIN order_items i USING (org_id, order_id)
         WHERE o.org_id = 'demo' AND extract(year FROM o.order_date) = $1`,
        [year],
      ),
    );
    expect(summary).toMatchObject({ orders: found!.orders, units: found!.units });
    expect(summary.revenue).toBeCloseTo(Number(found!.revenue), 2);
    expect(summary.months.reduce((sum, m) => sum + m.orders, 0)).toBe(found!.orders);
    expect(summary.top_products.length).toBeLessThanOrEqual(10);
    expect(JSON.stringify(summary)).not.toMatch(/Rival|Secret/);
  });

  it("is empty for a year with no orders", async () => {
    const lines = await as("demo", (q) => orderPage(q, "demo", { year: 2001, after: 0, upTo: 1e9, size: 10 }));
    expect(summarise(2001, [totalsOf(lines)])).toMatchObject({ orders: 0, revenue: 0, months: [] });
  });
});

describe("a report's row", () => {
  const status = (id: string) => as("demo", async (q) => (await findReport(q, "demo", { reportId: id }))!.status);
  async function start() {
    const id = crypto.randomUUID();
    await as("demo", (q) => createReport(q, "demo", "asha", id, year));
    return id;
  }

  it("is published only once its numbers are saved, and stays published", async () => {
    const id = await start();
    await as("demo", (q) => publish(q, "demo", id, "boss"));
    expect(await status(id)).toBe("running");
    const { summary } = await read(100);
    // Saved and published twice, as a retried step would.
    for (let i = 0; i < 2; i++) await as("demo", (q) => saveSummary(q, "demo", id, summary));
    for (let i = 0; i < 2; i++) await as("demo", (q) => publish(q, "demo", id, "boss"));
    await as("demo", (q) => endReport(q, "demo", id, "failed", "too late"));
    expect(await status(id)).toBe("published");
  });

  it("is not published after it has been refused", async () => {
    const id = await start();
    await as("demo", (q) => endReport(q, "demo", id, "refused", "no"));
    await as("demo", (q) => publish(q, "demo", id, "boss"));
    expect(await status(id)).toBe("refused");
  });

  it("can't be moved to another person or year", async () => {
    const id = await start();
    for (const change of ["created_by = 'someone'", "year = 2000", "org_id = org_id"]) {
      await expect(as("demo", (q) => q(`UPDATE reports SET ${change} WHERE report_id = '${id}'`))).rejects.toThrow(
        /permission denied/,
      );
    }
  });
});
