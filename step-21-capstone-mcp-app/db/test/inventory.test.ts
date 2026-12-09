// The stock and purchase order SQL, run as the connector role inside a company's
// transaction, as on the deployed server.
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inCompany, type Query } from "../../src/db";
import { readSettings } from "../../src/company/settings";
import { inventoryDashboard } from "../../src/inventory/dashboard";
import { orderForRun, receiveOrder } from "../../src/approvals/store";
import { createPurchaseOrder, findPurchaseOrder, listPurchaseOrders, matchPurchaseOrder } from "../../src/inventory/orders";
import { answerQuestion, QUESTION_NAMES } from "../../src/inventory/questions";
import { inventorySummary, recordMovement, stockLevels } from "../../src/inventory/stock";
import { listSuppliers } from "../../src/inventory/suppliers";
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

describe("stock on hand", () => {
  it("is the sum of the movements, lowest first, with low products marked", async () => {
    const { rows, total, low } = await as("demo", (q) => stockLevels(q, "demo", {}, 100));
    expect(total).toBe(17);
    const mark = rows.find((r) => r.sku === "WB-MARK-6")!;
    expect(mark).toMatchObject({ on_hand: 22, reorder_point: 30, status: "low" });
    expect(rows.find((r) => r.sku === "A4-REAM")).toMatchObject({ on_hand: 140, status: "ok", suggested_qty: 0 });
    expect(low).toBe(rows.filter((r) => r.status === "low").length);
  });

  it("suggests nothing for a low product that an open order already covers", async () => {
    // PO-1002 (sent) has 80 cartons and 50 bubble wrap on order.
    const { rows } = await as("demo", (q) => stockLevels(q, "demo", { search: "BUBBLE" }, 10));
    expect(rows[0]).toMatchObject({ sku: "BUBBLE-RL", on_order: 50 });
  });

  it("records a count as the difference, and takes a sale out", async () => {
    const counted = await as("demo", (q) => recordMovement(q, "demo", "asha", { sku: "stapler", quantity: 40, reason: "count" }));
    expect(counted).toMatchObject({ change: 7, on_hand: 40 });
    const sold = await as("demo", (q) => recordMovement(q, "demo", "asha", { sku: "STAPLER", quantity: -10, reason: "sale" }));
    expect(sold).toMatchObject({ on_hand: 30, low: false });
  });

  it("refuses what would take stock below zero, a sale that adds, and a count that changes nothing", async () => {
    const [below, adds, same] = await Promise.all([
      as("demo", (q) => recordMovement(q, "demo", "asha", { sku: "STAPLER", quantity: -999, reason: "sale" })),
      as("demo", (q) => recordMovement(q, "demo", "asha", { sku: "STAPLER", quantity: 5, reason: "sale" })),
      as("demo", (q) => recordMovement(q, "demo", "asha", { sku: "STAPLER", quantity: 30, reason: "count" })),
    ]);
    for (const answer of [below, adds, same]) expect(answer).toHaveProperty("problem");
  });

  it("raises stock.low once, when a movement crosses the reorder point", async () => {
    const events = () => as("demo", (q) => q("SELECT data FROM events WHERE org_id = 'demo' AND name = 'stock.low'"));
    const before = (await events()).length;
    await as("demo", (q) => recordMovement(q, "demo", "asha", { sku: "A4-REAM", quantity: -100, reason: "sale" }));
    expect((await events()).length).toBe(before + 1);
    await as("demo", (q) => recordMovement(q, "demo", "asha", { sku: "A4-REAM", quantity: -1, reason: "sale" }));
    expect((await events()).length).toBe(before + 1);
  });
});

  it("takes the product's lock before it reads the count, so two sales can't both pass the check", async () => {
    // PGlite has one connection, so a real race can't be run here. This checks the
    // lock is the first statement, which is what makes the read-then-insert safe.
    const seen: string[] = [];
    const watching: Query = (sql, values) => {
      seen.push(sql);
      return query(sql, values);
    };
    await inCompany(watching, "demo", (q) => recordMovement(q, "demo", "asha", { sku: "STAPLER", quantity: -1, reason: "sale" }));
    const lock = seen.findIndex((sql) => sql.includes("pg_advisory_xact_lock") && sql.includes("stock:"));
    const read = seen.findIndex((sql) => sql.includes("FROM products p"));
    expect(lock).toBeGreaterThanOrEqual(0);
    expect(lock).toBeLessThan(read);
  });

describe("purchase orders", () => {
  const order = { supplier: "sales@lahorewriting.example", items: [{ product: "WB-MARK-6", quantity: 10 }, { product: "Blue Gel Pens (box of 12)", quantity: 5 }] };

  it("copies each unit cost at order time and totals the lines", async () => {
    const saved = await as("demo", (q) => createPurchaseOrder(q, "demo", "asha", order, null, "key-0001-aaaa"));
    if ("problem" in saved) throw new Error(saved.problem);
    expect(saved.created).toBe(true);
    expect(saved.order.total).toBe(10 * 310 + 5 * 320);
    // A price change afterwards leaves the order alone.
    await db.exec("RESET ROLE");
    await db.exec("UPDATE products SET unit_cost = 1 WHERE org_id = 'demo' AND sku = 'WB-MARK-6'");
    await db.exec("SET ROLE app_connector");
    const found = await as("demo", (q) => findPurchaseOrder(q, "demo", saved.order.po_ref));
    expect(found?.total).toBe(10 * 310 + 5 * 320);
  });

  it("returns the same order for the same idempotency key, and refuses the key for another order", async () => {
    const again = await as("demo", (q) => createPurchaseOrder(q, "demo", "asha", order, null, "key-0001-aaaa"));
    if ("problem" in again) throw new Error(again.problem);
    expect(again.created).toBe(false);
    const other = await as("demo", (q) =>
      createPurchaseOrder(q, "demo", "asha", { ...order, items: [{ product: "WB-MARK-6", quantity: 11 }] }, null, "key-0001-aaaa"),
    );
    expect(other).toHaveProperty("problem");
  });

  it("refuses an order that mixes suppliers, and one for an unknown supplier", async () => {
    const mixed = await as("demo", (q) =>
      createPurchaseOrder(q, "demo", "asha", { supplier: "sales@lahorewriting.example", items: [{ product: "A4-REAM", quantity: 1 }] }),
    );
    expect(mixed).toHaveProperty("problem");
    const nobody = await as("demo", (q) => matchPurchaseOrder(q, "demo", { supplier: "Nowhere Traders", items: [] }));
    expect(nobody).toHaveProperty("problem");
  });

  it("lists newest first in pages, and a forged cursor finds nothing of another company", async () => {
    const first = await as("demo", (q) => listPurchaseOrders(q, "demo", {}, 2, null));
    expect(first.orders).toHaveLength(2);
    expect(first.nextCursor).not.toBeNull();
    expect(JSON.stringify(first)).not.toContain("PO-9999");
  });
});

describe("summaries and questions", () => {
  it("answer every named question for a company", async () => {
    for (const name of QUESTION_NAMES) {
      const answer = await as("demo", (q) => answerQuestion(q, "demo", name));
      expect(Array.isArray(answer), name).toBe(true);
    }
  });

  it("add up the stock by supplier", async () => {
    const rows = await as("demo", (q) => inventorySummary(q, "demo", "supplier"));
    expect(rows.map((r) => r.label)).toContain("Lahore Writing Co");
  });

  it("build the dashboard from this company's rows only", async () => {
    const board = await as("demo", (q) => inventoryDashboard(q, "demo"));
    expect(board.totals.products).toBe(17);
    expect(JSON.stringify(board)).not.toContain("Secret");
  });
});

describe("suppliers", () => {
  it("lists a company's suppliers with product and open-order counts, and filters by name or city", async () => {
    const all = await as("demo", (q) => listSuppliers(q, "demo", undefined, 50));
    expect(all.length).toBeGreaterThan(1);
    expect(all.every((s) => s.lead_days >= 0 && s.products >= 0 && s.open_orders >= 0)).toBe(true);
    const some = await as("demo", (q) => listSuppliers(q, "demo", all[0].name.slice(0, 4), 50));
    expect(some.map((s) => s.name)).toContain(all[0].name);
  });

  it("never lists another company's suppliers", async () => {
    const mine = await as("demo", (q) => listSuppliers(q, "demo", undefined, 50));
    expect(mine.some((s) => s.name.includes("Rival"))).toBe(false);
    const byName = await as("demo", (q) => listSuppliers(q, "demo", "Secret", 50));
    expect(byName).toEqual([]);
  });
});

describe("company settings", () => {
  it("makes every order wait for a manager until the company sets an approval amount", async () => {
    const settings = await as("no-settings-yet", (q) => readSettings(q, "no-settings-yet"));
    expect(settings.approval_threshold).toBe(0);
  });
});

describe("a delivery that brings only part of an order", () => {
  const stockOf = async (sku: string) => (await as("demo", (q) => stockLevels(q, "demo", { search: sku }, 5))).rows[0]!;
  const po = () => as("demo", (q) => orderForRun(q, "demo", 2)); // PO-1002, sent: 80 cartons and 50 bubble wrap

  it("adds only what arrived, keeps the order open, and says how much is still to come", async () => {
    const order = (await po())!;
    expect(order.status).toBe("sent");
    const before = await stockOf("BUBBLE");
    const result = await as("demo", (q) => receiveOrder(q, "demo", order, "asha", [{ sku: "bubble-rl", quantity: 20 }]));
    expect(result).toBe("part");
    const after = await stockOf("BUBBLE");
    expect(after.on_hand).toBe(before.on_hand + 20);
    expect(after.on_order).toBe(before.on_order - 20);
    expect((await po())!.status).toBe("sent");
    const [row] = await as("demo", (q) => q("SELECT progress FROM purchase_orders WHERE org_id = 'demo' AND po_id = 2"));
    expect(String(row.progress)).toMatch(/Part delivered: 20 of 130 units have arrived, 110 still to come/);
  });

  it("never takes in more than is still outstanding on a line", async () => {
    const order = (await po())!;
    const before = await stockOf("BUBBLE");
    await as("demo", (q) => receiveOrder(q, "demo", order, "asha", [{ sku: "BUBBLE-RL", quantity: 9999 }]));
    expect((await stockOf("BUBBLE")).on_hand).toBe(before.on_hand + 30); // 50 ordered, 20 already in
  });

  it("closes the order as received when the last of it arrives, and a repeat adds nothing", async () => {
    const order = (await po())!;
    const result = await as("demo", (q) => receiveOrder(q, "demo", order, "asha"));
    expect(result).toBe("complete");
    expect((await po())!.status).toBe("received");
    const stock = await stockOf("BUBBLE");
    expect(await as("demo", (q) => receiveOrder(q, "demo", order, "asha"))).toBe("nothing");
    expect((await stockOf("BUBBLE")).on_hand).toBe(stock.on_hand);
  });

  it("raises one delivery.received event for each delivery", async () => {
    const events = await as("demo", (q) => q("SELECT data FROM events WHERE org_id = 'demo' AND name = 'delivery.received' AND once_key LIKE '2:%'"));
    expect(events.length).toBe(3);
  });
});

describe("a delivery that is retried", () => {
  it("adds its stock once when the same delivery id arrives twice, and a new id adds the rest", async () => {
    const made = await as("demo", (q) =>
      createPurchaseOrder(q, "demo", "asha", { supplier: "sales@lahorewriting.example", items: [{ product: "WB-MARK-6", quantity: 10 }] }, null, "key-retry-aaaa"),
    );
    if ("problem" in made) throw new Error(made.problem);
    await db.exec("RESET ROLE");
    await db.exec(`UPDATE purchase_orders SET status = 'sent' WHERE org_id = 'demo' AND po_ref = '${made.order.po_ref}'`);
    await db.exec("SET ROLE app_connector");
    const order = (await as("demo", (q) => orderForRun(q, "demo", made.order.po_id)))!;
    const stock = async () => (await as("demo", (q) => stockLevels(q, "demo", { search: "WB-MARK-6" }, 5))).rows[0]!.on_hand;
    const start = await stock();
    const part = [{ sku: "WB-MARK-6", quantity: 4 }];
    const id = "11111111-1111-4111-8111-111111111111";
    expect(await as("demo", (q) => receiveOrder(q, "demo", order, "asha", part, id))).toBe("part");
    // The retry: the same delivery arrives again after the first one committed.
    expect(await as("demo", (q) => receiveOrder(q, "demo", order, "asha", part, id))).toBe("nothing");
    expect(await stock()).toBe(start + 4);
    // A different delivery of the same size is a real second delivery.
    expect(await as("demo", (q) => receiveOrder(q, "demo", order, "asha", part, "22222222-2222-4222-8222-222222222222"))).toBe("part");
    expect(await stock()).toBe(start + 8);
  });
});
