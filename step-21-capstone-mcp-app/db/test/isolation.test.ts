// Proof that companies stay apart, on a real Postgres in memory:
//
//   * every table, read as one company with no WHERE clause, shows only its rows;
//   * every read function, run for each company, shows only that company's data;
//   * a query that forgot org_id still finds nothing of another company, because
//     row-level security checks it a second time.
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inCompany, type Query } from "../../src/db";
import { inventoryDashboard } from "../../src/inventory/dashboard";
import { findPurchaseOrder, listPurchaseOrders, reorderFormOptions } from "../../src/inventory/orders";
import { answerQuestion, QUESTION_NAMES } from "../../src/inventory/questions";
import { describeSchema } from "../../src/inventory/schema";
import { inventorySummary, stockLevels } from "../../src/inventory/stock";
import { applyMigrations } from "../../scripts/lib/migrate";
import { MIGRATIONS, runnerFor } from "./database";
import { RIVAL } from "./tools";

const db = new PGlite({ extensions: { vector } });
const query: Query = async (sql, values) => (await db.query<Record<string, unknown>>(sql, values)).rows;
const as = <R>(org: string, run: (q: Query) => Promise<R>) => inCompany(query, org, run);

beforeAll(async () => {
  await applyMigrations(runnerFor(db), MIGRATIONS);
  await db.exec(RIVAL);
  await db.exec("SET ROLE app_connector");
});
afterAll(() => db.close());

const TABLES = [
  "suppliers", "categories", "products", "purchase_orders", "purchase_order_lines", "stock_movements",
  "tenants", "company_settings", "company_playbooks", "policy_documents", "policy_passages",
  "imports", "import_rows", "events", "company_plans", "billing_checkouts", "stripe_events",
];

describe("every table", () => {
  it.each(TABLES)("%s shows a company only its own rows, with no WHERE clause", async (table) => {
    for (const org of ["demo", "rival"]) {
      const rows = await as(org, (q) => q(`SELECT org_id FROM public.${table}`));
      expect(new Set(rows.map((r) => r.org_id)).size, `${table} as ${org}`).toBeLessThanOrEqual(1);
      for (const row of rows) expect(row.org_id).toBe(org);
    }
  });

  it.each(TABLES)("%s shows nothing when no company is set", async (table) => {
    expect((await query(`SELECT 1 FROM public.${table}`)).length).toBe(0);
  });
});

const reads = (org: string): ((q: Query) => Promise<unknown>)[] => [
  (q: Query) => stockLevels(q, org, {}, 100),
  (q: Query) => stockLevels(q, org, { onlyLow: true }, 100),
  (q: Query) => inventorySummary(q, org, "supplier"),
  (q: Query) => inventorySummary(q, org, "category"),
  (q: Query) => listPurchaseOrders(q, org, {}, 50, null),
  (q: Query) => findPurchaseOrder(q, org, "PO-9999"),
  (q: Query) => findPurchaseOrder(q, org, "PO-1001"),
  (q: Query) => reorderFormOptions(q, org),
  (q: Query) => inventoryDashboard(q, org),
  (q: Query) => describeSchema(q, org),
  ...QUESTION_NAMES.map((name) => (q: Query) => answerQuestion(q, org, name)),
];

describe("every read function", () => {
  it("shows the demo company nothing of the rival's", async () => {
    const seen = JSON.stringify(await Promise.all(reads("demo").map((read) => as("demo", read))));
    expect(seen).not.toMatch(/Secret|PO-9999|rival\.example|RIVAL-SECRET/);
  });

  it("shows the rival nothing of the demo company's", async () => {
    const seen = JSON.stringify(await Promise.all(reads("rival").map((read) => as("rival", read))));
    expect(seen).toContain("Secret Widget");
    expect(seen).not.toMatch(/Karachi Paper|Lahore Writing|PO-1001|WB-MARK/);
  });
});

describe("a query that forgot org_id", () => {
  it("still finds only the company's own rows", async () => {
    const rows = await as("rival", (q) =>
      q("SELECT p.name FROM products p JOIN purchase_order_lines l USING (product_id) JOIN stock_movements m USING (product_id)"),
    );
    expect(rows.every((r) => r.name === "Secret Widget")).toBe(true);
  });

  it("can't write a row for another company", async () => {
    await expect(
      as("demo", (q) => q("INSERT INTO purchase_orders (org_id, po_ref, supplier_id) VALUES ('rival', 'PO-PLANTED', 1)")),
    ).rejects.toThrow(/row-level security/);
  });

  it("can't move a row to another company", async () => {
    await expect(
      as("demo", (q) => q("UPDATE suppliers SET org_id = 'rival' WHERE supplier_id = 1")),
    ).rejects.toThrow(/row-level security|permission denied/);
  });
});
