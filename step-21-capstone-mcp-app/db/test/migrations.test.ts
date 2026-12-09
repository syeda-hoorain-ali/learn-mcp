import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { appendFileSync, cpSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyMigrations } from "../../scripts/lib/migrate";
import { brokenGuards } from "../../scripts/lib/guards";
import { seedCompany } from "../../scripts/lib/seed";
import { MIGRATIONS, runnerFor } from "./database";

const db = new PGlite({ extensions: { vector } });
const run = runnerFor(db);
let firstRun: string[];

beforeAll(async () => {
  firstRun = await applyMigrations(run, MIGRATIONS);
});
afterAll(() => db.close());

const copyOfMigrations = () => {
  const directory = mkdtempSync(join(tmpdir(), "migrations-"));
  cpSync(MIGRATIONS, directory, { recursive: true });
  return directory;
};

describe("the migration runner", () => {
  it("applies each file once, in order", async () => {
    expect(firstRun[0]).toBe("001_inventory.sql");
    expect(firstRun).toEqual([...firstRun].sort());
    expect(await applyMigrations(run, MIGRATIONS)).toEqual([]);
  });

  it("refuses to continue if a file that already ran was edited", async () => {
    const directory = copyOfMigrations();
    appendFileSync(join(directory, "001_inventory.sql"), "-- edited\n");
    await expect(applyMigrations(run, directory)).rejects.toThrow("changed after it ran");
  });

  it("undoes the whole file when one statement fails", async () => {
    const directory = copyOfMigrations();
    writeFileSync(join(directory, "900_broken.sql"), "CREATE TABLE half_done (id int); SELECT * FROM no_such_table;");
    await expect(applyMigrations(run, directory)).rejects.toThrow("rolled back");
    const rows = await run.rows("SELECT to_regclass('half_done') AS found");
    expect(rows[0]!.found).toBeNull();
    expect(await applyMigrations(run, MIGRATIONS)).toEqual([]);
  });
});

const TABLES = ["suppliers", "categories", "products", "purchase_orders", "purchase_order_lines", "stock_movements"];

const counts = async (orgId: string) =>
  Object.fromEntries(
    await Promise.all(
      TABLES.map(async (table) => {
        const rows = await run.rows(`SELECT count(*)::int AS rows FROM ${table} WHERE org_id = $1`, [orgId]);
        return [table, rows[0]!.rows];
      }),
    ),
  );

describe("the demo stockroom", () => {
  it("has the rows the README's examples use", async () => {
    expect(await counts("demo")).toEqual({
      suppliers: 5,
      categories: 5,
      products: 17,
      purchase_orders: 3,
      purchase_order_lines: 6,
      stock_movements: 34,
    });
  });

  it("adds up to the stock on hand the comments promise", async () => {
    const rows = await run.rows(
      `SELECT sku, sum(m.quantity)::int AS on_hand FROM stock_movements m
       JOIN products p USING (org_id, product_id) WHERE org_id = 'demo' GROUP BY sku`,
    );
    const by = Object.fromEntries(rows.map((r) => [r.sku, r.on_hand]));
    expect(by["WB-MARK-6"]).toBe(22);
    expect(by["A4-REAM"]).toBe(140);
    expect(by["CALC-DESK"]).toBe(6);
  });

  it.each([
    ["a product of another company's supplier", "INSERT INTO products (org_id, sku, category_id, supplier_id, name, unit_cost, reorder_point, reorder_qty) VALUES ('demo', 'NEW-1', 1, 999, 'x', 1, 1, 1)", "foreign key"],
    ["a quantity of zero on an order line", "UPDATE purchase_order_lines SET quantity = 0", "check constraint"],
    ["a movement of nothing", "INSERT INTO stock_movements (org_id, product_id, quantity, reason) VALUES ('demo', 1, 0, 'count')", "check constraint"],
    ["a lower-case SKU", "UPDATE products SET sku = 'lower-case' WHERE product_id = 1", "check constraint"],
    ["a second supplier with the same email", "INSERT INTO suppliers (org_id, name, email, city, lead_days) SELECT org_id, 'Copy', email, city, 1 FROM suppliers LIMIT 1", "unique constraint"],
    ["deleting a supplier who has products", "DELETE FROM suppliers WHERE supplier_id = 1 AND org_id = 'demo'", "foreign key"],
  ])("refuses %s", async (_what, sql, reason) => {
    await expect(db.query(sql)).rejects.toThrow(reason);
  });
});

describe("seeding a company", () => {
  it("gives it its own copy, with only the received order, and leaves the demo company alone", async () => {
    await seedCompany(run, "company_a");
    expect(await counts("company_a")).toEqual({
      suppliers: 5, categories: 5, products: 17, purchase_orders: 1, purchase_order_lines: 2, stock_movements: 34,
    });
    expect((await counts("demo")).purchase_orders).toBe(3);
    expect((await counts("company_b")).products).toBe(0);
  });

  it("won't copy twice, or into the demo company", async () => {
    await expect(seedCompany(run, "company_a")).rejects.toThrow("already has rows");
    await expect(seedCompany(run, "demo")).rejects.toThrow("can be seeded");
  });

  it("leaves room for new ids afterwards", async () => {
    await db.exec("BEGIN");
    await db.query("INSERT INTO suppliers (org_id, name, email, city, lead_days) VALUES ('company_a', 'New', 'new@shop.example', 'Lahore', 2)");
    await db.exec("ROLLBACK");
  });
});

describe("the connector role", () => {
  beforeAll(() => db.exec("SET ROLE app_connector"));
  afterAll(() => db.exec("RESET ROLE"));

  it("sees no rows until a company is set", async () => {
    for (const table of TABLES) {
      expect((await db.query(`SELECT 1 FROM ${table} LIMIT 1`)).rows, table).toEqual([]);
    }
  });

  it.each([
    "DELETE FROM purchase_order_lines",
    "UPDATE stock_movements SET quantity = 99",
    "DELETE FROM stock_movements",
    "TRUNCATE purchase_orders",
    "CREATE TABLE public.mine (id int)",
    "SELECT * FROM public.schema_migrations",
  ])("is refused: %s", async (sql) => {
    await expect(db.query(sql)).rejects.toThrow(/permission denied|must be owner/);
  });
});

describe("the safety rules", () => {
  it("all hold after the migrations", async () => {
    expect(await brokenGuards(run)).toEqual([]);
  });

  // Each planted problem is inside a transaction that is rolled back.
  it.each([
    ["ALTER ROLE app_connector BYPASSRLS", "can skip row-level security"],
    ["ALTER TABLE purchase_orders NO FORCE ROW LEVEL SECURITY", "lacks forced row-level security"],
    ["ALTER POLICY same_company ON purchase_orders WITH CHECK (true)", "doesn't compare org_id"],
    ["GRANT TRUNCATE ON purchase_orders TO app_connector", "may TRUNCATE"],
    ["CREATE FUNCTION public.peek() RETURNS int LANGUAGE sql SECURITY DEFINER AS 'SELECT 1'", "SECURITY DEFINER"],
    ["CREATE VIEW public.all_orders AS SELECT * FROM purchase_orders; GRANT SELECT ON public.all_orders TO app_connector", "security_invoker"],
  ])("notice: %s", async (sql, rule) => {
    await db.exec("BEGIN");
    try {
      await db.exec(sql);
      expect((await brokenGuards(run)).join("\n")).toContain(rule);
    } finally {
      await db.exec("ROLLBACK");
    }
  });
});

describe("seeding under row-level security", () => {
  it("works for a role that can't skip it", async () => {
    await db.exec(`
      CREATE ROLE plain_owner NOLOGIN NOBYPASSRLS;
      GRANT USAGE ON SCHEMA public TO plain_owner;
      GRANT SELECT, INSERT ON ALL TABLES IN SCHEMA public TO plain_owner;
      SET ROLE plain_owner;`);
    try {
      await seedCompany(run, "company_c");
    } finally {
      await db.exec("RESET ROLE");
    }
    expect((await counts("company_c")).products).toBe(17);
  });
});
