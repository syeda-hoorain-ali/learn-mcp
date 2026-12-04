// The real SQL behind the report tools, run as the connector role.
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inCompany, type Query } from "../../src/db";
import { COMPARISON_NAMES, compareDesigns, type ComparisonName } from "../../src/sales/compare";
import { answerQuestion, QUESTION_NAMES, type QuestionName } from "../../src/sales/questions";
import { describeSchema } from "../../src/sales/schema";
import { applyMigrations } from "../../scripts/lib/migrate";
import { MIGRATIONS, runnerFor } from "./database";
import { RIVAL } from "./tools";

const db = new PGlite({ extensions: { vector } });
const query: Query = async (sql, values) =>
  (await db.query<Record<string, unknown>>(sql, values)).rows;

beforeAll(async () => {
  await applyMigrations(runnerFor(db), MIGRATIONS);
  await db.exec(RIVAL);
  // Everything below runs with only the rights the Worker has.
  await db.exec("SET ROLE app_connector");
});
afterAll(() => db.close());

const ask = (orgId: string, name: QuestionName) =>
  inCompany(query, orgId, (q) => answerQuestion(q, orgId, name));
const compare = (orgId: string, name: ComparisonName) =>
  inCompany(query, orgId, (q) => compareDesigns(q, orgId, name));
const describeFor = (orgId: string) => inCompany(query, orgId, (q) => describeSchema(q, orgId));

// One after another: a connection holds one transaction at a time.
async function everything(orgId: string) {
  const answers: unknown[] = [];
  for (const name of QUESTION_NAMES) answers.push(await ask(orgId, name));
  for (const name of COMPARISON_NAMES) answers.push(await compare(orgId, name));
  answers.push(await describeFor(orgId));
  return answers;
}

describe("the ten questions", () => {
  it("are ten, and each has an answer for the demo company", async () => {
    expect(QUESTION_NAMES).toHaveLength(10);
    for (const name of QUESTION_NAMES) {
      const rows = await ask("demo", name);
      expect(rows.length, name).toBeGreaterThan(0);
      for (const value of Object.values(rows[0]!)) {
        expect(["string", "number"], name).toContain(typeof value);
      }
    }
  });

  it("add up: months, categories and cities give the same total", async () => {
    const total = async (name: "monthly_revenue" | "revenue_by_category" | "revenue_by_city") =>
      (await ask("demo", name)).reduce((sum, r) => sum + Number(r.revenue), 0);
    const [overall] = await ask("demo", "average_order_value");

    expect(overall!.orders).toBe(145);
    for (const name of ["monthly_revenue", "revenue_by_category", "revenue_by_city"] as const) {
      expect(await total(name), name).toBeCloseTo(Number(overall!.revenue), 2);
    }
  });

  it("name last month's biggest buyer", async () => {
    const [first] = await ask("demo", "best_customers_latest_month");
    expect(first).toMatchObject({ month: "2026-11", customer: "Bismillah Stationers", revenue: 74120 });
  });

  it("show the price that changed", async () => {
    expect(await ask("demo", "price_changes")).toEqual([
      { product: "A4 Paper Ream", lowest_paid: 1450, highest_paid: 1590, list_price_now: 1590 },
    ]);
  });
});

describe("tenant isolation", () => {
  it("never shows one company another's rows", async () => {
    const demo = JSON.stringify(await everything("demo"));
    expect(demo).not.toMatch(/secret|999999/i);

    const rival = JSON.stringify(await everything("rival"));
    expect(rival).toContain("Rival Secret Shop");
    expect(rival).not.toMatch(/Sunrise|Stapler|Karachi/);
  });

  it("gives a company without data nothing at all", async () => {
    for (const name of QUESTION_NAMES) {
      expect(await ask("nobody", name), name).toEqual([]);
    }
    for (const name of COMPARISON_NAMES) {
      const result = await compare("nobody", name);
      expect(result.totals).toEqual({ flat: 0, normalized: 0 });
      expect(result.differences).toEqual([]);
      expect(result.anomalies.customersWithSeveralCities).toEqual([]);
      expect(result.anomalies.storedOnOnlyOneRow).toEqual([]);
    }
    expect((await describeFor("nobody")).map((t) => t.rows)).toEqual([0, 0, 0, 0, 0]);
  });

  it("treats a company id as a value, never as SQL", async () => {
    expect(await ask("demo' OR '1'='1", "best_customers")).toEqual([]);
  });
});

describe("describe_schema", () => {
  it("shows the five tables with their keys, even to the connector role", async () => {
    const tables = await describeFor("demo");

    expect(tables.map((t) => t.name)).toEqual([
      "customers",
      "categories",
      "products",
      "orders",
      "order_items",
    ]);
    const items = tables.at(-1)!;
    expect(items.rows).toBe(342);
    expect(items.keys[0]).toBe("PRIMARY KEY (org_id, order_id, product_id)");
    expect(items.keys.filter((key) => key.startsWith("FOREIGN KEY"))).toHaveLength(2);
    expect(items.columns.map((c) => c.name)).toContain("unit_price");
  });
});

describe("compare_designs", () => {
  it("explains why one customer has two cities", async () => {
    const { anomalies } = await compare("demo", "customers_by_city");

    expect(anomalies.customersWithSeveralCities).toMatchObject([
      { customer: "Sunrise Mart", city: "Hyderabad", orders: 15, city_in_new_design: "Karachi" },
      { customer: "Sunrise Mart", city: "Karachi", orders: 4, city_in_new_design: "Karachi" },
    ]);
  });

  it("shows the spreadsheet counting one customer twice", async () => {
    const result = await compare("demo", "customers_by_city");

    expect(result.totals).toEqual({ flat: 14, normalized: 13 });
    expect(result.differences).toEqual([{ label: "Hyderabad", flat: 1, normalized: null }]);
  });

  it("shows revenue the spreadsheet loses in cells with several values", async () => {
    const result = await compare("demo", "revenue_by_product");

    expect(result.totals.flat).toBeLessThan(result.totals.normalized);
    expect(result.anomalies.rowsWithSeveralValuesInACell.rows).toBe(6);
    expect(result.anomalies.storedOnOnlyOneRow).toEqual(
      expect.arrayContaining([
        { kind: "customer", name: "Northern Traders" },
        { kind: "product", name: "Label Printer" },
      ]),
    );
  });
});
