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
    expect(firstRun[0]).toBe("001_flat_sales.sql");
    expect(firstRun).toEqual([...firstRun].sort());
    expect(await applyMigrations(run, MIGRATIONS)).toEqual([]);
  });

  it("refuses to continue if a file that already ran was edited", async () => {
    const directory = copyOfMigrations();
    appendFileSync(join(directory, "001_flat_sales.sql"), "-- edited\n");
    await expect(applyMigrations(run, directory)).rejects.toThrow("changed after it ran");
  });

  it("undoes the whole file when one statement fails", async () => {
    const directory = copyOfMigrations();
    writeFileSync(
      join(directory, "900_broken.sql"),
      "CREATE TABLE half_done (id int); SELECT * FROM no_such_table;",
    );
    await expect(applyMigrations(run, directory)).rejects.toThrow("rolled back");

    const rows = await run.rows("SELECT to_regclass('half_done') AS found");
    expect(rows[0]!.found).toBeNull();
    expect(await applyMigrations(run, MIGRATIONS)).toEqual([]);
  });
});

describe("the flat spreadsheet", () => {
  it("has cells that hold several values", async () => {
    const rows = await run.rows(
      "SELECT 1 FROM staging.flat_sales WHERE product_name LIKE '%; %'",
    );
    expect(rows.length).toBeGreaterThan(2);
  });

  it("gives one customer two cities", async () => {
    const rows = await run.rows(`
      SELECT customer_email FROM staging.flat_sales
      GROUP BY customer_email HAVING count(DISTINCT customer_city) > 1`);
    expect(rows).toEqual([{ customer_email: "orders@sunrisemart.example" }]);
  });

  it("can't record a new product without inventing an order", async () => {
    await expect(
      db.query(`INSERT INTO staging.flat_sales (org_id, line_id, product_name, category, unit_price)
                VALUES ('demo', 9999, 'Glue Stick', 'Desk', '90.00')`),
    ).rejects.toThrow("not-null");
  });

  it("keeps a customer and a product on a single row", async () => {
    const rows = await run.rows(`
      SELECT product_name FROM staging.flat_sales WHERE customer_name = 'Northern Traders'
      UNION ALL
      SELECT customer_name FROM staging.flat_sales WHERE product_name LIKE '%Label Printer%'`);
    expect(rows).toEqual([{ product_name: "Label Printer" }, { product_name: "Northern Traders" }]);
  });
});

describe("first normal form", () => {
  it("makes one row for every value that was in the spreadsheet", async () => {
    const rows = await run.rows(`
      SELECT
        (SELECT sum(cardinality(string_to_array(product_name, '; ')))::int
         FROM staging.flat_sales) AS values_in_cells,
        (SELECT count(*)::int FROM staging.sales_1nf) AS rows`);
    expect(rows[0]!.rows).toBe(rows[0]!.values_in_cells);
  });

  it("keeps each product with its own price and quantity", async () => {
    const rows = await run.rows(`
      SELECT product_name, category, unit_price::text, quantity FROM staging.sales_1nf
      WHERE org_id = 'demo' AND order_ref = 'SO-1012'
        AND product_name IN ('Box Files (pack of 5)', 'Carton Boxes (pack of 20)')
      ORDER BY product_name`);
    expect(rows).toEqual([
      { product_name: "Box Files (pack of 5)", category: "Desk", unit_price: "1100.00", quantity: 11 },
      { product_name: "Carton Boxes (pack of 20)", category: "Packaging", unit_price: "2100.00", quantity: 2 },
    ]);
  });

  it("leaves no list in any cell", async () => {
    const rows = await run.rows(`
      SELECT 1 FROM staging.sales_1nf WHERE product_name LIKE '%;%' OR category LIKE '%;%'`);
    expect(rows).toEqual([]);
  });
});

describe("second normal form", () => {
  it("loses nothing: joining the tables gives back every 1NF row", async () => {
    const joined = `
      SELECT i.org_id, i.order_ref, i.product_name, o.order_date, o.customer_name,
             o.customer_email, o.customer_city, p.category, i.unit_price, i.quantity
      FROM staging.order_items_2nf i
      JOIN staging.orders_2nf o USING (org_id, order_ref)
      JOIN staging.products_2nf p USING (org_id, product_name)`;
    const original = `
      SELECT org_id, order_ref, product_name, order_date, customer_name,
             customer_email, customer_city, category, unit_price, quantity
      FROM staging.sales_1nf`;
    expect(await run.rows(`(${joined}) EXCEPT ALL (${original})`)).toEqual([]);
    expect(await run.rows(`(${original}) EXCEPT ALL (${joined})`)).toEqual([]);
  });

  it("keeps today's price on the product and the paid price on old orders", async () => {
    const rows = await run.rows(`
      SELECT p.list_price::text, min(i.unit_price)::text AS paid_before
      FROM staging.products_2nf p JOIN staging.order_items_2nf i USING (org_id, product_name)
      WHERE p.product_name = 'A4 Paper Ream' GROUP BY p.list_price`);
    expect(rows).toEqual([{ list_price: "1590.00", paid_before: "1450.00" }]);
  });

  it("can now record a product nobody has ordered", async () => {
    await db.exec("BEGIN");
    await db.query(
      "INSERT INTO staging.products_2nf VALUES ('demo', 'Glue Stick', 'Desk', 90)",
    );
    await db.exec("ROLLBACK");
  });

  it("refuses a line that borrows another company's order", async () => {
    await expect(
      db.query(`INSERT INTO staging.order_items_2nf
                VALUES ('other', 'SO-1001', 'Stapler', 1, 650)`),
    ).rejects.toThrow("foreign key");
  });
});

const SALES_TABLES = ["customers", "categories", "products", "orders", "order_items"];

const counts = async (orgId: string) =>
  Object.fromEntries(
    await Promise.all(
      SALES_TABLES.map(async (table) => {
        const rows = await run.rows(
          `SELECT count(*)::int AS rows FROM ${table} WHERE org_id = $1`,
          [orgId],
        );
        return [table, rows[0]!.rows];
      }),
    ),
  );

const DEMO = { customers: 13, categories: 5, products: 18, orders: 145, order_items: 342 };

describe("third normal form", () => {
  it("stores each customer, category, product and order once", async () => {
    expect(await counts("demo")).toEqual(DEMO);
  });

  it("changes nothing but the old city of the customer who had two", async () => {
    const joined = `
      SELECT i.org_id, o.order_ref, p.name, o.order_date, c.name, c.email, c.city,
             k.name, i.unit_price, i.quantity
      FROM order_items i
      JOIN orders o USING (org_id, order_id)
      JOIN customers c USING (org_id, customer_id)
      JOIN products p USING (org_id, product_id)
      JOIN categories k USING (org_id, category_id)`;
    const original = `
      SELECT org_id, order_ref, product_name, order_date, customer_name,
             customer_email, customer_city, category, unit_price, quantity
      FROM staging.sales_1nf`;
    const lost = await run.rows(`(${original}) EXCEPT ALL (${joined})`);
    expect(lost.length).toBeGreaterThan(0);
    expect(lost.every((row) => row.customer_name === "Sunrise Mart")).toBe(true);
    expect(lost.every((row) => row.customer_city === "Hyderabad")).toBe(true);

    const city = await run.rows(`SELECT city FROM customers WHERE name = 'Sunrise Mart'`);
    expect(city).toEqual([{ city: "Karachi" }]);
  });

  it.each([
    ["an order for another company's customer", "INSERT INTO orders (org_id, customer_id, order_ref, order_date) VALUES ('other', 1, 'X-1', '2026-01-01')", "foreign key"],
    ["a quantity of zero", "UPDATE order_items SET quantity = 0", "check constraint"],
    ["a second customer with the same email", "INSERT INTO customers (org_id, name, email, city) SELECT org_id, 'Copy', email, city FROM customers LIMIT 1", "unique constraint"],
    ["deleting a customer who has orders", "DELETE FROM customers WHERE name = 'Northern Traders'", "foreign key"],
  ])("refuses %s", async (_what, sql, reason) => {
    await expect(db.query(sql)).rejects.toThrow(reason);
  });
});

describe("seeding a company", () => {
  it("gives it its own copy and leaves the demo company alone", async () => {
    await seedCompany(run, "company_a");
    expect(await counts("company_a")).toEqual(DEMO);
    expect(await counts("demo")).toEqual(DEMO);
    expect(await counts("company_b")).toEqual(
      Object.fromEntries(SALES_TABLES.map((table) => [table, 0])),
    );
  });

  it("won't copy twice, or into the demo company", async () => {
    await expect(seedCompany(run, "company_a")).rejects.toThrow("already has rows");
    await expect(seedCompany(run, "demo")).rejects.toThrow("can be seeded");
    expect(await counts("company_a")).toEqual(DEMO);
  });

  it("leaves room for new ids afterwards", async () => {
    await db.exec("BEGIN");
    await db.query(
      "INSERT INTO customers (org_id, name, email, city) VALUES ('company_a', 'New', 'new@shop.example', 'Lahore')",
    );
    await db.exec("ROLLBACK");
  });
});

describe("the connector role", () => {
  beforeAll(() => db.exec("SET ROLE app_connector"));
  afterAll(() => db.exec("RESET ROLE"));

  it("sees no rows until a company is set", async () => {
    for (const table of [...SALES_TABLES, "staging.flat_sales"]) {
      expect((await db.query(`SELECT 1 FROM ${table} LIMIT 1`)).rows, table).toEqual([]);
    }
  });

  it.each([
    "DELETE FROM order_items",
    "UPDATE orders SET order_date = '2000-01-01'",
    "UPDATE products SET list_price = 0",
    "INSERT INTO categories (org_id, name) VALUES ('demo', 'x')",
    "TRUNCATE orders",
    "DROP TABLE staging.flat_sales",
    "CREATE TABLE staging.mine (id int)",
    "CREATE TABLE public.mine (id int)",
    "SELECT * FROM staging.orders_2nf",
    "SELECT * FROM public.schema_migrations",
  ])("is refused: %s", async (sql) => {
    await expect(db.query(sql)).rejects.toThrow(/permission denied|must be owner/);
  });
});

describe("the safety rules", () => {
  it("all hold after the migrations", async () => {
    expect(await brokenGuards(run)).toEqual([]);
  });

  it("leave step 5's role with nothing", async () => {
    const [row] = await run.rows("SELECT rolcanlogin FROM pg_roles WHERE rolname = 'app_reader'");
    expect(row!.rolcanlogin).toBe(false);
  });

  // Each planted problem is inside a transaction that is rolled back.
  it.each([
    ["ALTER ROLE app_connector BYPASSRLS", "can skip row-level security"],
    ["ALTER TABLE orders NO FORCE ROW LEVEL SECURITY", "lacks forced row-level security"],
    ["ALTER POLICY same_company ON orders WITH CHECK (true)", "doesn't compare org_id"],
    ["GRANT TRUNCATE ON orders TO app_connector", "may TRUNCATE"],
    ["CREATE FUNCTION public.peek() RETURNS int LANGUAGE sql SECURITY DEFINER AS 'SELECT 1'", "SECURITY DEFINER"],
    ["CREATE VIEW public.all_orders AS SELECT * FROM orders; GRANT SELECT ON public.all_orders TO app_connector", "security_invoker"],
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
      GRANT USAGE ON SCHEMA public, staging TO plain_owner;
      GRANT SELECT, INSERT ON ALL TABLES IN SCHEMA public, staging TO plain_owner;
      SET ROLE plain_owner;`);
    try {
      await seedCompany(run, "company_c");
    } finally {
      await db.exec("RESET ROLE");
    }
    expect(await counts("company_c")).toEqual(DEMO);
  });
});
