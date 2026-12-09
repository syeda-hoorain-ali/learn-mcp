// The order tools' real SQL, run as the connector role inside a company's
// transaction, as on the deployed server.
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inCompany, type Query } from "../../src/db";
import { applyMigrations } from "../../scripts/lib/migrate";
import { MIGRATIONS, runnerFor } from "./database";
import { toolsFor } from "./tools";

const db = new PGlite({ extensions: { vector } });
const query: Query = async (sql, values) =>
  (await db.query<Record<string, unknown>>(sql, values)).rows;
const call = toolsFor("demo", (run) => inCompany(query, "demo", run));

beforeAll(async () => {
  await applyMigrations(runnerFor(db), MIGRATIONS);
  await db.exec("SET ROLE app_connector");
});
afterAll(() => db.close());

const count = async () => {
  const [row] = await inCompany(query, "demo", (q) =>
    q("SELECT (SELECT count(*) FROM orders)::int AS orders, (SELECT count(*) FROM order_items)::int AS items"),
  );
  return row;
};

describe("forTenant's transaction", () => {
  it("sets the company only until the transaction ends", async () => {
    await inCompany(query, "demo", async (q) => {
      expect((await q("SELECT count(*)::int AS n FROM orders"))[0]!.n).toBeGreaterThan(0);
    });
    expect(await query("SELECT 1 FROM orders")).toEqual([]);
  });

  it("undoes everything when something fails", async () => {
    const before = await count();
    await expect(
      inCompany(query, "demo", async (q) => {
        await q("INSERT INTO orders (org_id, customer_id, order_ref, order_date) VALUES ('demo', 1, 'X-1', '2026-01-01')");
        await q("INSERT INTO order_items VALUES ('demo', 999999, 1, 1, 1)");
      }),
    ).rejects.toThrow("foreign key");
    expect(await count()).toEqual(before);
  });
});

describe("list_orders", () => {
  it("pages through every order once, newest first", async () => {
    const seen: string[] = [];
    const dates: string[] = [];
    let cursor: string | undefined;
    do {
      const { structuredContent: page } = await call("list_orders", { limit: 20, cursor });
      for (const order of page.orders) {
        seen.push(order.order_ref);
        dates.push(order.order_date);
      }
      cursor = page.next_cursor ?? undefined;
    } while (cursor);

    expect(seen).toHaveLength(145);
    expect(new Set(seen).size).toBe(145);
    expect(dates).toEqual([...dates].sort().reverse());
  });

  it("filters by date, customer and product", async () => {
    const { structuredContent } = await call("list_orders", {
      from: "2026-11-01",
      to: "2026-11-30",
      customer: "sunrise",
      limit: 50,
    });
    expect(structuredContent.orders.length).toBeGreaterThan(0);
    for (const order of structuredContent.orders) {
      expect(order.customer).toBe("Sunrise Mart");
      expect(order.order_date.startsWith("2026-11")).toBe(true);
    }
    const paper = await call("list_orders", { product: "a4 paper" });
    for (const order of paper.structuredContent.orders) expect(order.products).toContain("A4 Paper");
  });

  it("treats % and quotes as ordinary text", async () => {
    for (const customer of ["%", "' OR '1'='1"]) {
      expect((await call("list_orders", { customer })).structuredContent.orders).toEqual([]);
    }
  });

  it.each([
    [{ cursor: "nonsense" }, "cursor"],
    [{ from: "2026-02-01", to: "2026-01-01" }, "after"],
  ])("explains bad input: %j", async (args, word) => {
    const result = await call("list_orders", args);
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain(word);
  });
});

describe("get_sales_summary", () => {
  it("gives the same totals however it groups", async () => {
    const by = async (group_by: string) =>
      (await call("get_sales_summary", { group_by, limit: 3 })).structuredContent;
    const [month, product, customer] = [await by("month"), await by("product"), await by("customer")];

    expect(month.totals.orders).toBe(145);
    expect(product.totals).toEqual(month.totals);
    expect(customer.totals).toEqual(month.totals);
    expect(customer.rows).toHaveLength(3);
    expect(customer.groups).toBe(13);
  });

  it("is empty, not wrong, for a range with no sales", async () => {
    const result = await call("get_sales_summary", { group_by: "month", from: "2030-01-01" });
    expect(result.structuredContent.totals).toEqual({ orders: 0, units: 0, revenue: 0 });
  });
});

describe("create_order", () => {
  const items = [{ product: "a4 paper ream", quantity: 3 }, { product: "Desk Calculator", quantity: 1 }];

  it("saves the order and copies the catalog price", async () => {
    const before = await count();
    const { structuredContent: order } = await call("create_order", { customer: "sunrise mart", items });

    expect(order.customer).toBe("Sunrise Mart");
    expect(order.items[0]).toEqual({ product: "A4 Paper Ream", quantity: 3, unit_price: 1590 });
    expect(order.total).toBe(3 * 1590 + order.items[1].unit_price);
    expect(await count()).toEqual({ orders: Number(before!.orders) + 1, items: Number(before!.items) + 2 });

    const listed = await call("list_orders", { limit: 1 });
    expect(listed.structuredContent.orders[0]).toMatchObject({ order_ref: order.order_ref, total: order.total });
    const [saved] = await inCompany(query, "demo", (q) =>
      q("SELECT created_by FROM orders WHERE order_ref = $1", [order.order_ref]),
    );
    expect(saved!.created_by).toBe("tester");
  });

  it("numbers the next order after the last", async () => {
    const first = await call("create_order", { customer: "Sunrise Mart", items });
    const second = await call("create_order", { customer: "Sunrise Mart", items });
    const number = (r: typeof first) => Number(r.structuredContent.order_ref.slice(3));
    expect(number(second)).toBe(number(first) + 1);
  });

  it.each([
    ["an unknown customer", { customer: "Nobody", items }, "No customer matches"],
    ["an unknown product", { customer: "Sunrise Mart", items: [{ product: "Nothing", quantity: 1 }] }, "No product matches"],
    ["a product listed twice", { customer: "Sunrise Mart", items: [items[0], items[0]] }, "listed twice"],
  ])("saves nothing for %s, and says why", async (_what, input, reason) => {
    const before = await count();
    const result = await call("create_order", input);
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain(reason);
    expect(await count()).toEqual(before);
  });

  it.each([
    { customer: "Sunrise Mart", items: [] },
    { customer: "Sunrise Mart", items: [{ product: "A4 Paper Ream", quantity: 0 }] },
    { customer: "Sunrise Mart", items: [{ product: "A4 Paper Ream", quantity: 1, unit_price: 1 }] },
    { customer: "Sunrise Mart", items, org_id: "rival" },
  ])("rejects input %j", (input) => {
    expect(() => call("create_order", input)).toThrow();
  });
});

// Last, because it adds an order and the tests above count them.
describe("an order made from a draft", () => {
  const draftId = "3f6c1d1e-8a55-4c1b-9a0e-5b8a0f2d7c11";
  const save = async () => {
    const { createOrder } = await import("../../src/sales/orders");
    return inCompany(query, "demo", async (q) => {
      const [c] = await q("SELECT email FROM customers ORDER BY customer_id LIMIT 1");
      const [p] = await q("SELECT name FROM products ORDER BY product_id LIMIT 1");
      return createOrder(q, "demo", "tester", { customer: String(c!.email), items: [{ product: String(p!.name), quantity: 3 }] }, draftId);
    });
  };

  it("is saved once, however often the draft is submitted", async () => {
    const before = (await count())!;
    const first = await save();
    const again = await save();
    expect(first).toHaveProperty("order.order_ref");
    expect(again).toEqual(first);
    expect(await count()).toEqual({ orders: Number(before.orders) + 1, items: Number(before.items) + 1 });
  });

  it("can't be doubled even by a direct insert", async () => {
    await expect(
      inCompany(query, "demo", (q) =>
        q("INSERT INTO orders (org_id, customer_id, order_ref, order_date, draft_id) VALUES ('demo', 1, 'X-2', '2026-01-01', $1)", [draftId]),
      ),
    ).rejects.toThrow("orders_one_per_draft");
  });
});

describe("create_order with an idempotency key", () => {
  const items = [{ product: "a4 paper ream", quantity: 2 }];
  const key = () => `key-${crypto.randomUUID()}`;

  it("returns the order already saved when the same call is retried", async () => {
    const k = key();
    const before = await count();
    const first = await call("create_order", { customer: "Sunrise Mart", items, idempotency_key: k });
    const retry = await call("create_order", { customer: "sunrise mart", items, idempotency_key: k });

    expect(first.isError).toBeFalsy();
    expect(retry.structuredContent).toEqual(first.structuredContent);
    expect(await count()).toEqual({ orders: Number(before!.orders) + 1, items: Number(before!.items) + 1 });
  });

  it("saves two orders for two keys", async () => {
    const before = await count();
    await call("create_order", { customer: "Sunrise Mart", items, idempotency_key: key() });
    await call("create_order", { customer: "Sunrise Mart", items, idempotency_key: key() });
    expect((await count())!.orders).toBe(Number(before!.orders) + 2);
  });

  it("refuses a key that was used for a different order, and saves nothing", async () => {
    const k = key();
    await call("create_order", { customer: "Sunrise Mart", items, idempotency_key: k });
    const before = await count();
    const other = await call("create_order", {
      customer: "Sunrise Mart",
      items: [{ product: "a4 paper ream", quantity: 3 }],
      idempotency_key: k,
    });
    expect(other.isError).toBe(true);
    expect(other.content[0]?.text).toContain("already used for a different order");
    expect(await count()).toEqual(before);
  });

});

describe("find_products with no query", () => {
  it("lists the catalog in name order, so \"the first product\" has an answer", async () => {
    const { structuredContent } = await call("find_products", { limit: 50 });
    const names = structuredContent.products.map((p: { name: string }) => p.name);
    expect(names.length).toBeGreaterThan(1);
    expect(names).toEqual([...names].sort((a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)));
    expect(structuredContent.products[0].similarity).toBeNull();
  });
});
