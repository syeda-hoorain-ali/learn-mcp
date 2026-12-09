// Proof that companies stay apart, on a real Postgres in memory:
//
//   * the data matrix acts as one company against every table and every tool;
//   * the query check runs the tools' own SQL as a role that skips row-level
//     security, which finds a missing org_id filter the matrix can't see;
//   * each check is shown a planted bug that it must catch.
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inCompany, type Query } from "../../src/db";
import { COMPARISON_NAMES, compareDesigns } from "../../src/sales/compare";
import { createOrder, GROUPING_NAMES, listOrders, orderFormOptions, salesSummary } from "../../src/sales/orders";
import { customRange, salesDashboard, salesForecast } from "../../src/sales/dashboard";
import { answerQuestion, QUESTION_NAMES } from "../../src/sales/questions";
import { describeSchema } from "../../src/sales/schema";
import { saveDocument, searchPolicies } from "../../src/search/policies";
import { findProducts, listProducts } from "../../src/search/products";
import { applyMigrations } from "../../scripts/lib/migrate";
import { MIGRATIONS, runnerFor } from "./database";
import { RIVAL, toolsFor } from "./tools";

const db = new PGlite({ extensions: { vector } });
const query: Query = async (sql, values) =>
  (await db.query<Record<string, unknown>>(sql, values)).rows;

/** A planted bug: changes the SQL on its way to the database. */
type Plant = (sql: string) => string;
const noPlant: Plant = (sql) => sql;
const planted = (plant: Plant): Query => (sql, values) => query(plant(sql), values);

const TABLES = [
  "public.customers",
  "public.categories",
  "public.products",
  "public.orders",
  "public.order_items",
  "staging.flat_sales",
  "staging.sales_1nf",
  "staging.orders_2nf",
  "staging.products_2nf",
  "staging.order_items_2nf",
  "public.tenants",
  "public.company_settings",
  "public.company_playbooks",
  "public.policy_documents",
  "public.policy_passages",
  "public.imports",
  "public.import_rows",
  "public.reports",
  "public.events",
  "public.company_plans",
  "public.billing_checkouts",
  "public.stripe_events",
];

// Every stored vector in these tests, so a search finds whatever it may see.
const NEAR = new Array<number>(1024).fill(0.1);
const EVERYTHING = { model: "test-words-v1", thresholds: { policy: -1, product: -1 } };

// Anything that belongs only to one of the two companies.
const DEMO_ONLY = /Sunrise|Stapler|Karachi|Bismillah/;
const RIVAL_ONLY = /Rival|Secret|999999/;

beforeAll(async () => {
  await applyMigrations(runnerFor(db), MIGRATIONS);
  await db.exec(RIVAL);
  // The step 7 tables have no sample rows, so give both companies one.
  for (const org of ["demo", "rival"]) {
    await db.exec(`
      INSERT INTO public.imports (org_id, import_id, created_by, total_rows)
        VALUES ('${org}', '00000000-0000-4000-8000-000000000001', 'tester', 1);
      INSERT INTO public.import_rows (org_id, import_id, row_number, error)
        VALUES ('${org}', '00000000-0000-4000-8000-000000000001', 1, '${org === "demo" ? "Sunrise failure" : "Rival Secret failure"}');
      INSERT INTO public.reports (org_id, report_id, created_by, year)
        VALUES ('${org}', '00000000-0000-4000-8000-000000000002', 'tester', 2025);
      INSERT INTO public.events (org_id, event_id, seq, name, data, created_by)
        VALUES ('${org}', '00000000-0000-4000-8000-000000000003', 1, 'order.created',
                '{"customer_name": "${org === "demo" ? "Sunrise buyer" : "Rival Secret buyer"}"}', 'tester');
      INSERT INTO public.tenants VALUES ('${org}', 'enterprise', 'HYPERDRIVE_ENTERPRISE');
      INSERT INTO public.company_settings VALUES ('${org}', 'PKR', 7, 1, 'tester');
      INSERT INTO public.company_playbooks (org_id, updated_by) VALUES ('${org}', 'tester');
      INSERT INTO public.company_plans (org_id, plan, status, stripe_subscription, changed_at)
        VALUES ('${org}', 'pro', 'active', 'sub_${org}', now());
      INSERT INTO public.billing_checkouts (session_id, org_id, plan, requested_by)
        VALUES ('cs_test_${org}', '${org}', 'pro', 'tester');
      INSERT INTO public.stripe_events (event_id, org_id, type) VALUES ('evt_${org}', '${org}', 'test');
      INSERT INTO public.policy_documents VALUES ('${org}', 'returns', 'Returns', 'returns.md', 'tester');
      INSERT INTO public.policy_passages VALUES
        ('${org}', 'returns', 3, '${org === "demo" ? "Sunrise rule" : "Rival Secret rule"}',
         (SELECT array_fill(0.1::real, ARRAY[1024])::vector), 'test-words-v1');
      UPDATE public.products SET description_model = 'test-words-v1',
        description = coalesce(description, 'Rival Secret description'),
        description_embedding = array_fill(0.1::real, ARRAY[1024])::vector
        WHERE org_id = '${org}';`);
  }
  // A role with every data right and no way past row-level security, so the
  // policies are tested on their own, without the connector's missing grants.
  await db.exec(`
    CREATE ROLE every_right NOLOGIN NOBYPASSRLS;
    GRANT USAGE ON SCHEMA public, staging TO every_right;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public, staging TO every_right;`);
});
afterAll(() => db.close());

/** Runs something as a role, then goes back to the superuser. */
async function as<Result>(role: string, run: () => Promise<Result>): Promise<Result> {
  await db.exec(`SET ROLE ${role}`);
  try {
    return await run();
  } finally {
    await db.exec("RESET ROLE");
  }
}

/** The error a statement raises for a company, or "" if it ran. Always undone. */
async function attempt(orgId: string | null, sql: string, values: unknown[] = []) {
  await db.exec("BEGIN");
  try {
    if (orgId) await query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const rows = await query(sql, values);
    return { error: "", rows };
  } catch (error) {
    return { error: (error as Error).message, rows: [] };
  } finally {
    await db.exec("ROLLBACK");
  }
}

interface Options {
  /** A planted bug in the SQL. */
  plant?: Plant;
  /** A planted bug: queries run without the company's transaction. */
  outsideForTenant?: boolean;
}

/** Acts as the rival against every table and tool. Returns what went wrong. */
async function dataMatrix({ plant = noPlant, outsideForTenant = false }: Options = {}) {
  const failures: string[] = [];
  const fail = (when: boolean, what: string) => void (when && failures.push(what));

  // A demo row of each table, to try to write back from outside.
  const samples = new Map<string, unknown>();
  for (const table of TABLES) {
    const [sample] = await query(`SELECT to_jsonb(t) AS row FROM ${table} t WHERE org_id = 'demo' LIMIT 1`);
    samples.set(table, sample!.row);
  }
  const [free] = await query(
    `SELECT product_id FROM products WHERE org_id = 'demo' AND product_id NOT IN
       (SELECT product_id FROM order_items WHERE org_id = 'demo' AND order_id = 1) LIMIT 1`,
  );
  // Rows that would be perfectly valid, apart from the company writing them.
  const newRows: [sql: string, values: unknown[]][] = [
    ["INSERT INTO orders (org_id, customer_id, order_ref, order_date) VALUES ('demo', 1, 'X-1', '2026-01-01')", []],
    ["INSERT INTO order_items VALUES ('demo', 1, $1, 1, 1)", [free!.product_id]],
  ];

  await as("every_right", async () => {
    for (const table of TABLES) {
      const noCompany = await attempt(null, `SELECT 1 FROM ${table}`);
      fail(noCompany.rows.length > 0, `${table}: rows visible with no company set`);
      const read = await attempt("rival", `SELECT 1 FROM ${table} WHERE org_id <> 'rival'`);
      fail(read.rows.length > 0, `${table}: rival reads another company`);
      for (const [verb, sql] of [
        ["updates", `UPDATE ${table} SET org_id = org_id WHERE org_id = 'demo' RETURNING 1`],
        ["deletes", `DELETE FROM ${table} WHERE org_id = 'demo' RETURNING 1`],
      ] as const) {
        const result = await attempt("rival", sql);
        fail(result.rows.length > 0, `${table}: rival ${verb} another company`);
      }
      const insert = await attempt(
        "rival",
        `INSERT INTO ${table} OVERRIDING SYSTEM VALUE SELECT * FROM jsonb_populate_record(NULL::${table}, $1)`,
        [samples.get(table)],
      );
      fail(!insert.error.includes("row-level security"), `${table}: rival may write a demo row`);
    }
    for (const [sql, values] of newRows) {
      const result = await attempt("rival", sql, values);
      fail(!result.error.includes("row-level security"), `rival may add a new demo row: ${sql}`);
    }
  });

  await as("app_connector", async () => {
    for (const table of TABLES) {
      for (const sql of [`UPDATE ${table} SET org_id = org_id`, `DELETE FROM ${table}`, `TRUNCATE ${table}`, `ALTER TABLE ${table} DISABLE ROW LEVEL SECURITY`]) {
        const result = await attempt("rival", sql);
        // Saving settings needs UPDATE. Row-level security limits it to the
        // company's own row, which the block above proves.
        // Documents are replaced the same way: their row is updated, and their
        // passages are deleted and added again.
        const allowed =
          (["public.company_settings", "public.company_playbooks", "public.policy_documents"].includes(table) && sql.startsWith("UPDATE")) ||
          (table === "public.policy_passages" && sql.startsWith("DELETE"));
        fail(!allowed && !/permission denied|must be owner/.test(result.error), `connector may: ${sql}`);
      }
    }

    const db_ = <Result>(run: (q: Query) => Promise<Result>) =>
      outsideForTenant ? run(planted(plant)) : inCompany(planted(plant), "rival", run);
    const call = toolsFor("rival", db_);
    const text = async (name: string, args: object) => JSON.stringify(await call(name, args));

    const reads: [name: string, args: object, own: boolean][] = [
      ["describe_schema", {}, false],
      ...QUESTION_NAMES.map((question) => ["answer_business_question", { question }, false] as [string, object, boolean]),
      ...COMPARISON_NAMES.map((question) => ["compare_designs", { question }, false] as [string, object, boolean]),
      ["list_orders", { limit: 50 }, true],
      ["open_order_form", {}, true],
      ["list_orders", { customer: "Sunrise" }, false],
      ["get_sales_summary", { group_by: "customer" }, true],
      ["get_sales_summary", { group_by: "product" }, true],
      ["show_sales_dashboard", { from: "2000-01-01", to: "2099-12-31" }, true],
      ["search_sales_policy", { question: "rule" }, false],
      ["find_products", { query: "description" }, false],
      // The rival's catalog, listed by name: only its own product.
      ["find_products", { limit: 50 }, true],
    ];
    for (const [name, args, own] of reads) {
      const answer = await text(name, args);
      const label = `${name} ${JSON.stringify(args)}`;
      fail(DEMO_ONLY.test(answer), `${label}: shows demo data to rival`);
      fail(own && !RIVAL_ONLY.test(answer), `${label}: rival can't see its own data`);
    }
    const counts = await call("describe_schema", {});
    const rows = counts.structuredContent?.tables.map((t: { rows: number }) => t.rows);
    fail(String(rows) !== "1,1,1,1,1", `describe_schema: counts ${rows} for the rival`);

    // Another company's customer must look exactly like one that doesn't exist.
    for (const [real, fake, args] of [
      ["Sunrise Mart", "Nowhere Mart", (name: string) => ({ customer: name, items: [{ product: "Secret Widget", quantity: 1 }] })],
      ["A4 Paper Ream", "A9 Paper Ream", (name: string) => ({ customer: "Rival Secret Shop", items: [{ product: name, quantity: 1 }] })],
    ] as const) {
      const other = await text("create_order", args(real));
      const missing = await text("create_order", args(fake));
      fail(!other.includes("Nothing was saved"), `create_order accepted "${real}" from the rival`);
      fail(other.replaceAll(real, "?") !== missing.replaceAll(fake, "?"), `create_order tells "${real}" from a missing one`);
    }
    const own = await call("create_order", { customer: "Rival Secret Shop", items: [{ product: "Secret Widget", quantity: 1 }] });
    fail(Boolean(own.isError), "create_order: the rival can't record its own order");
  });

  // Undo the one order the matrix saved.
  await db.exec(`
    DELETE FROM order_items i USING orders o
      WHERE i.org_id = o.org_id AND i.order_id = o.order_id AND o.created_by = 'tester';
    DELETE FROM orders WHERE created_by = 'tester';`);
  return failures;
}

/** Every data function behind a tool, so the query check can run each one. */
function operations(orgId: string): [string, (q: Query) => Promise<unknown>][] {
  const mine = orgId === "demo"
    ? { customer: "Sunrise Mart", product: "A4 Paper Ream" }
    : { customer: "Rival Secret Shop", product: "Secret Widget" };
  return [
    ...QUESTION_NAMES.map((n) => [n, (q: Query) => answerQuestion(q, orgId, n)] as [string, (q: Query) => Promise<unknown>]),
    ...COMPARISON_NAMES.map((n) => [`compare ${n}`, (q: Query) => compareDesigns(q, orgId, n)] as [string, (q: Query) => Promise<unknown>]),
    ...GROUPING_NAMES.map((n) => [`summary by ${n}`, (q: Query) => salesSummary(q, orgId, n, {}, 50)] as [string, (q: Query) => Promise<unknown>]),
    ["describe_schema", (q) => describeSchema(q, orgId)],
    ["search_sales_policy", (q) => searchPolicies(q, orgId, NEAR, EVERYTHING)],
    ["find_products", (q) => findProducts(q, orgId, NEAR, EVERYTHING)],
    ["find_products listing", (q) => listProducts(q, orgId, 50)],
    ["add_policy_document", async (q) => {
      await saveDocument(q, orgId, "tester", { id: "returns", title: "Returns", file: "returns.md" }, [{ line: 1, content: "New rule" }], [NEAR], "test-words-v1");
      return q("SELECT org_id, document_id, line, content FROM policy_passages WHERE org_id = $1 ORDER BY 1, 2, 3", [orgId]);
    }],
    ["list_orders", (q) => listOrders(q, orgId, {}, 50)],
    ["show_sales_dashboard", (q) => salesDashboard(q, orgId, customRange("2000-01-01", "2099-12-31"), { revenue: null, orders: null })],
    ["get_sales_forecast", (q) => salesForecast(q, orgId, new Date(), 3)],
    ["open_order_form", (q) => orderFormOptions(q, orgId)],
    ["list_orders filtered", (q) => listOrders(q, orgId, { customer: mine.customer, product: mine.product, from: "2026-01-01" }, 5)],
    ["create_order", (q) => createOrder(q, orgId, "tester", { customer: mine.customer, items: [{ product: mine.product, quantity: 2 }] })],
    ["create_order unknown customer", (q) => createOrder(q, orgId, "tester", { customer: "Nobody", items: [{ product: mine.product, quantity: 1 }] })],
    ["create_order unknown product", (q) => createOrder(q, orgId, "tester", { customer: mine.customer, items: [{ product: "Nothing", quantity: 1 }] })],
  ];
}

/**
 * With row-level security skipped, only the queries' own filters are left. Each
 * must give the same answer as it does with row-level security on.
 */
async function queryCheck(plant: Plant = noPlant) {
  const failures: string[] = [];
  for (const orgId of ["demo", "rival"]) {
    for (const [name, run] of operations(orgId)) {
      const result = async () => {
        await db.exec("BEGIN");
        try {
          await query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
          return JSON.stringify(await run(planted(plant)));
        } catch (error) {
          return `error: ${(error as Error).message}`;
        } finally {
          await db.exec("ROLLBACK");
        }
      };
      const guarded = await as("app_connector", result);
      // The superuser skips every policy.
      const bare = await result();
      if (bare !== guarded) failures.push(`${name} as ${orgId}: a query is missing its org_id filter`);
    }
  }
  return failures;
}

// Takes the company filter out of every query that filters orders by it.
const dropOrgFilter: Plant = (sql) => sql.replaceAll("WHERE o.org_id = $1", "WHERE $1::text IS NOT NULL");

describe("the data matrix", () => {
  it("covers every table that has a company", async () => {
    const rows = await query(
      `SELECT table_schema || '.' || table_name AS name FROM information_schema.columns
       WHERE column_name = 'org_id' ORDER BY 1`,
    );
    expect(rows.map((r) => r.name)).toEqual([...TABLES].sort());
  });

  it("finds nothing of another company's", async () => {
    expect(await dataMatrix()).toEqual([]);
  });

  it("catches planted bug 1: a policy whose WITH CHECK is true", async () => {
    await db.exec("ALTER POLICY same_company ON orders WITH CHECK (true)");
    try {
      expect(await dataMatrix()).toContainEqual(expect.stringContaining("rival may add a new demo row"));
    } finally {
      await db.exec("ALTER POLICY same_company ON orders WITH CHECK (org_id = current_setting('app.tenant_id', true))");
    }
  });

  it("catches planted bug 2: a query outside forTenant", async () => {
    expect(await dataMatrix({ outsideForTenant: true })).toContainEqual(
      expect.stringContaining("rival can't see its own data"),
    );
  });

  it("can't catch planted bug 3: a query with no org_id filter", async () => {
    expect(await dataMatrix({ plant: dropOrgFilter })).toEqual([]);
  });
});

describe("the query check", () => {
  it("passes the real queries", async () => {
    expect(await queryCheck()).toEqual([]);
  });

  it("catches planted bug 3: a query with no org_id filter", async () => {
    const failures = await queryCheck(dropOrgFilter);
    expect(failures).toContainEqual(expect.stringContaining("list_orders as rival"));
    expect(failures).toContainEqual(expect.stringContaining("summary by month"));
  });
});
