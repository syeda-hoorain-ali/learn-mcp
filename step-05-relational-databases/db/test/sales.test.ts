// The real SQL behind the tools, run as the read-only role.
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Query } from "../../src/db";
import { COMPARISON_NAMES, compareDesigns } from "../../src/sales/compare";
import { answerQuestion, QUESTION_NAMES } from "../../src/sales/questions";
import { describeSchema } from "../../src/sales/schema";
import { applyMigrations } from "../../scripts/lib/migrate";
import { MIGRATIONS, runnerFor } from "./database";

const db = new PGlite();
const query: Query = async (sql, values) =>
  (await db.query<Record<string, unknown>>(sql, values)).rows;

// A second company with its own, easy to spot, sales. Its ids repeat demo's, so
// a join that forgot org_id would mix the two up.
const RIVAL = `
INSERT INTO staging.flat_sales VALUES
  ('rival', 1, 'RV-1', '2026-11-30', 'Rival Secret Shop', 'secret@rival.example',
   'Secretville', 'Secret Widget', 'Secret Goods', '999999.00', '9');
INSERT INTO customers VALUES ('rival', 1, 'Rival Secret Shop', 'secret@rival.example', 'Secretville');
INSERT INTO categories VALUES ('rival', 1, 'Secret Goods');
INSERT INTO products VALUES ('rival', 1, 1, 'Secret Widget', 999999);
INSERT INTO orders VALUES ('rival', 1, 1, 'RV-1', '2026-11-30');
INSERT INTO order_items VALUES ('rival', 1, 1, 9, 999999);`;

beforeAll(async () => {
  await applyMigrations(runnerFor(db), MIGRATIONS);
  await db.exec(RIVAL);
  // Everything below runs with only the rights the Worker has.
  await db.exec("SET ROLE app_reader");
});
afterAll(() => db.close());

const everything = (orgId: string) =>
  Promise.all([
    ...QUESTION_NAMES.map((name) => answerQuestion(query, orgId, name)),
    ...COMPARISON_NAMES.map((name) => compareDesigns(query, orgId, name)),
    describeSchema(query, orgId),
  ]);

describe("the ten questions", () => {
  it("are ten, and each has an answer for the demo company", async () => {
    expect(QUESTION_NAMES).toHaveLength(10);
    for (const name of QUESTION_NAMES) {
      const rows = await answerQuestion(query, "demo", name);
      expect(rows.length, name).toBeGreaterThan(0);
      for (const value of Object.values(rows[0]!)) {
        expect(["string", "number"], name).toContain(typeof value);
      }
    }
  });

  it("add up: months, categories and cities give the same total", async () => {
    const total = async (name: "monthly_revenue" | "revenue_by_category" | "revenue_by_city") =>
      (await answerQuestion(query, "demo", name)).reduce((sum, r) => sum + Number(r.revenue), 0);
    const [overall] = await answerQuestion(query, "demo", "average_order_value");

    expect(overall!.orders).toBe(145);
    for (const name of ["monthly_revenue", "revenue_by_category", "revenue_by_city"] as const) {
      expect(await total(name), name).toBeCloseTo(Number(overall!.revenue), 2);
    }
  });

  it("name last month's biggest buyer", async () => {
    const [first] = await answerQuestion(query, "demo", "best_customers_latest_month");
    expect(first).toMatchObject({ month: "2026-11", customer: "Bismillah Stationers", revenue: 74120 });
  });

  it("show the price that changed", async () => {
    expect(await answerQuestion(query, "demo", "price_changes")).toEqual([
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
      expect(await answerQuestion(query, "nobody", name), name).toEqual([]);
    }
    for (const name of COMPARISON_NAMES) {
      const result = await compareDesigns(query, "nobody", name);
      expect(result.totals).toEqual({ flat: 0, normalized: 0 });
      expect(result.differences).toEqual([]);
      expect(result.anomalies.customersWithSeveralCities).toEqual([]);
      expect(result.anomalies.storedOnOnlyOneRow).toEqual([]);
    }
    expect((await describeSchema(query, "nobody")).map((t) => t.rows)).toEqual([0, 0, 0, 0, 0]);
  });

  it("treats a company id as a value, never as SQL", async () => {
    expect(await answerQuestion(query, "demo' OR '1'='1", "best_customers")).toEqual([]);
  });
});

describe("describe_schema", () => {
  it("shows the five tables with their keys, even to a read-only role", async () => {
    const tables = await describeSchema(query, "demo");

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
    const { anomalies } = await compareDesigns(query, "demo", "customers_by_city");

    expect(anomalies.customersWithSeveralCities).toMatchObject([
      { customer: "Sunrise Mart", city: "Hyderabad", orders: 15, city_in_new_design: "Karachi" },
      { customer: "Sunrise Mart", city: "Karachi", orders: 4, city_in_new_design: "Karachi" },
    ]);
  });

  it("shows the spreadsheet counting one customer twice", async () => {
    const result = await compareDesigns(query, "demo", "customers_by_city");

    expect(result.totals).toEqual({ flat: 14, normalized: 13 });
    expect(result.differences).toEqual([{ label: "Hyderabad", flat: 1, normalized: null }]);
  });

  it("shows revenue the spreadsheet loses in cells with several values", async () => {
    const result = await compareDesigns(query, "demo", "revenue_by_product");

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
