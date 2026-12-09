// The import's SQL, run as the connector role inside a company's transaction,
// as on the deployed server.
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inCompany, type Query } from "../../src/db";
import { parseCsv, type CsvRow } from "../../src/imports/csv";
import { createImport, failRows, importStatus, markQueued, refuseImport, resumableRows, saveRows } from "../../src/imports/store";
import { applyMigrations } from "../../scripts/lib/migrate";
import { MIGRATIONS, runnerFor } from "./database";
import { RIVAL } from "./tools";

const db = new PGlite({ extensions: { vector } });
const query: Query = async (sql, values) =>
  (await db.query<Record<string, unknown>>(sql, values)).rows;
const as = <R>(org: string, run: (q: Query) => Promise<R>) => inCompany(query, org, run);

let customer: string;
let product: string;
beforeAll(async () => {
  await applyMigrations(runnerFor(db), MIGRATIONS);
  await db.exec(RIVAL);
  await db.exec("SET ROLE app_connector");
  await as("demo", async (q) => {
    customer = String((await q("SELECT email FROM customers WHERE org_id = 'demo' LIMIT 1"))[0]!.email);
    product = String((await q("SELECT name FROM products WHERE org_id = 'demo' LIMIT 1"))[0]!.name);
  });
});
afterAll(() => db.close());

const row = (n: number, changed: Partial<Record<number, string>> = {}): CsvRow => ({
  n,
  fields: ["2025-03-14", customer, product, "5", "120.50"].map((value, i) => changed[i] ?? value),
});

async function start(total: number) {
  const id = crypto.randomUUID();
  const rows = Array.from({ length: total }, (_, i) => row(i + 1));
  await as("demo", (q) => createImport(q, "demo", "asha", id, rows));
  return id;
}
const save = (id: string, rows: CsvRow[]) => as("demo", (q) => saveRows(q, "demo", "asha", id, rows));
const status = (id: string) => as("demo", (q) => importStatus(q, "demo", "asha", id));
const orders = (id: string) =>
  as("demo", (q) =>
    q(
      `SELECT o.order_ref, o.order_date::text AS day, o.created_by, i.quantity::int AS quantity, i.unit_price::text AS price
       FROM orders o JOIN order_items i USING (org_id, order_id)
       WHERE o.order_ref LIKE $1 ORDER BY o.order_ref`,
      [`IMP-${id.slice(0, 8)}-%`],
    ),
  );

describe("reading the CSV", () => {
  const header = "order_date,customer,product,quantity,unit_price";

  it("keeps commas and quotes inside a quoted field, and skips blank lines", () => {
    expect(parseCsv(`﻿${header}\r\n2025-01-02,"Smith, ""Jo""",Pen,1,2\r\n\r\n`)).toEqual({
      rows: [{ n: 1, fields: ["2025-01-02", 'Smith, "Jo"', "Pen", "1", "2"] }],
    });
  });

  it.each([
    ["a wrong header", "date,customer\n1,2", "first line"],
    ["no rows", header, "no rows"],
    ["an open quote", `${header}\n"abc`, "never closed"],
    ["too many rows", `${header}\n${"a,b,c,1,1\n".repeat(501)}`, "at most 500"],
    ["a very long row", `${header}\n${"x".repeat(600)},b,c,1,1`, "longer than"],
  ])("refuses %s", (_name, text, said) => {
    expect((parseCsv(text) as { problem: string }).problem).toContain(said);
  });
});

describe("saving a message's rows", () => {
  it("saves good rows with the CSV's date and price, and records why others failed", async () => {
    const id = await start(7);
    const outcome = await save(id, [
      row(1),
      row(2, { 1: "Nobody Mart" }),
      row(3, { 2: "Secret Widget" }), // the rival's product
      row(4, { 0: "14/03/2025" }),
      row(5, { 3: "0" }),
      row(6, { 4: "-1" }),
      { n: 7, fields: ["2025-03-14"] },
    ]);
    expect(outcome).toBe("saved");
    expect(await orders(id)).toEqual([
      { order_ref: `IMP-${id.slice(0, 8)}-1`, day: "2025-03-14", created_by: "asha", quantity: 5, price: "120.50" },
    ]);
    const found = await status(id);
    expect(found).toMatchObject({ status: "finished", saved: 1, failed: 6, not_written: 0 });
    expect(JSON.stringify(found!.failures)).toContain('no product is called \\"Secret Widget\\"');
  });

  it("orders once when a message is delivered twice", async () => {
    const id = await start(3);
    await save(id, [row(1), row(2)]);
    await save(id, [row(1), row(2)]);
    await save(id, [row(2), row(3)]);
    expect(await orders(id)).toHaveLength(3);
    expect(await status(id)).toMatchObject({ status: "finished", saved: 3 });
  });

  it("saves nothing of a message when the database fails part way, so it can be retried", async () => {
    const id = await start(2);
    const broken: Query = (sql, values) =>
      sql.includes("INSERT INTO import_rows") ? Promise.reject(new Error("connection lost")) : query(sql, values);
    await expect(inCompany(broken, "demo", (q) => saveRows(q, "demo", "asha", id, [row(1), row(2)]))).rejects.toThrow(
      "connection lost",
    );
    expect(await orders(id)).toEqual([]);
    await save(id, [row(1), row(2)]);
    expect(await orders(id)).toHaveLength(2);
  });

  it("writes nothing once an import is stopped, and keeps the first reason", async () => {
    const id = await start(2);
    await save(id, [row(1)]);
    await as("demo", (q) => refuseImport(q, "demo", "asha", id, "Stopped: first"));
    await as("demo", (q) => refuseImport(q, "demo", "asha", id, "Stopped: second"));
    expect(await save(id, [row(2)])).toBe("refused");
    expect(await orders(id)).toHaveLength(1);
    expect(await status(id)).toMatchObject({ status: "refused", refused_reason: "Stopped: first", not_written: 1 });
  });

  it("marks given-up rows failed without touching rows already saved", async () => {
    const id = await start(2);
    await save(id, [row(1)]);
    await as("demo", (q) => failRows(q, "demo", "asha", id, [row(1), row(2)], "gave up"));
    expect(await status(id)).toMatchObject({ status: "finished", saved: 1, failed: 1 });
  });

  it("keeps the report small when many rows fail differently", async () => {
    const id = await start(40);
    await save(id, Array.from({ length: 40 }, (_, i) => row(i + 1, { 1: `Nobody ${i % 15}` })));
    const found = (await status(id))!;
    expect(found.failures).toHaveLength(10);
    expect(found.more_failure_reasons).toBe(5);
  });

  it("is invisible to another company and to another user", async () => {
    const id = await start(1);
    expect(await as("rival", (q) => saveRows(q, "rival", "asha", id, [row(1)]))).toBe("missing");
    expect(await as("demo", (q) => saveRows(q, "demo", "bilal", id, [row(1)]))).toBe("missing");
    // Even asking for demo's id inside the rival's transaction finds nothing.
    expect(await as("rival", (q) => saveRows(q, "demo", "asha", id, [row(1)]))).toBe("missing");
    expect(await as("rival", (q) => importStatus(q, "demo", "asha", id))).toBeNull();
    expect(await as("demo", (q) => importStatus(q, "demo", "bilal", id))).toBeNull();
    expect(await orders(id)).toEqual([]);
  });

  it("lets the connector change nothing but an import's stop reason and when it was queued", async () => {
    await expect(as("demo", (q) => q("UPDATE imports SET total_rows = 9"))).rejects.toThrow("permission denied");
    await expect(as("demo", (q) => q("DELETE FROM import_rows"))).rejects.toThrow("permission denied");
  });
});

describe("an import that never finished", () => {
  // Only the owner can change when an import began, so the test steps out of the
  // connector role for that one statement.
  async function backdate(id: string, minutes: number) {
    await db.exec("RESET ROLE");
    await db.query(
      `UPDATE imports SET created_at = now() - make_interval(mins => $2::int), queued_at = now() - make_interval(mins => $2::int)
       WHERE import_id = $1::uuid`,
      [id, minutes],
    );
    await db.exec("SET ROLE app_connector");
  }

  it("is running while it is recent, and stalled once it is old with rows unwritten", async () => {
    const id = await start(3);
    await save(id, [row(1)]);
    expect(await status(id)).toMatchObject({ status: "running", not_written: 2 });
    await backdate(id, 31);
    expect(await status(id)).toMatchObject({ status: "stalled", saved: 1, not_written: 2 });
  });

  it("is finished, not stalled, when every row was handled, however old", async () => {
    const id = await start(1);
    await save(id, [row(1)]);
    await backdate(id, 600);
    expect(await status(id)).toMatchObject({ status: "finished" });
  });

  const resumable = (id: string, user = "asha", org = "demo") =>
    as(org, (q) => resumableRows(q, "demo", user, id));

  it("can be resumed once stalled: only its unwritten rows go back on the queue", async () => {
    const id = await start(3);
    await save(id, [row(1)]);
    // Not while its rows may still be on their way.
    expect(await resumable(id)).toEqual({ outcome: "running" });
    await backdate(id, 31);
    expect(await resumable(id)).toEqual({ outcome: "resume", rows: [row(2), row(3)] });
    // Queued again, it is running for another while.
    await as("demo", (q) => markQueued(q, "demo", "asha", id));
    expect(await status(id)).toMatchObject({ status: "running", not_written: 2 });
    await save(id, [row(2), row(3)]);
    expect(await status(id)).toMatchObject({ status: "finished", saved: 3 });
    expect(await resumable(id)).toEqual({ outcome: "finished" });
  });

  it("can be resumed only by the person who started it, in their own company, and not once stopped", async () => {
    const id = await start(2);
    await backdate(id, 31);
    expect(await resumable(id, "bilal")).toEqual({ outcome: "missing" });
    expect(await resumable(id, "asha", "rival")).toEqual({ outcome: "missing" });
    await as("demo", (q) => refuseImport(q, "demo", "asha", id, "Stopped."));
    expect(await resumable(id)).toEqual({ outcome: "refused" });
  });
});

describe("who sees an import", () => {
  it("shows another admin of the company the import, but a member only their own", async () => {
    const id = await start(1);
    expect(await as("demo", (q) => importStatus(q, "demo", "bilal", id, true))).toMatchObject({ import_id: id });
    expect(await as("demo", (q) => importStatus(q, "demo", "bilal", id, false))).toBeNull();
    // Never across companies, even for an admin.
    expect(await as("rival", (q) => importStatus(q, "demo", "bilal", id, true))).toBeNull();
  });
});
