// The import's SQL, run as the connector role inside a company's transaction,
// as on the deployed server.
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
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

beforeAll(async () => {
  await applyMigrations(runnerFor(db), MIGRATIONS);
  await db.exec(RIVAL);
  await db.exec("SET ROLE app_connector");
});
afterAll(() => db.close());

// Each row counts a different product, so no row repeats another's SKU.
const SKUS = ["WB-MARK-6", "PM-MARK-4", "GEL-PEN-12", "HB-PEN-24", "A4-REAM", "EX-BOOK-12", "STK-NOTE-6", "CARTON-20", "BUBBLE-RL", "TAPE-6", "DISH-5L", "FLOOR-5L", "BAGS-100", "CALC-DESK", "STAPLER", "STAPLES-5K", "BOX-FILE-5"];
// A new count in each test, so a count never equals what an earlier test left on hand.
let counted = 500;
beforeEach(() => void counted++);
const row = (n: number, changed: Partial<Record<number, string>> = {}): CsvRow => ({
  n,
  fields: [SKUS[(n - 1) % SKUS.length]!, String(counted)].map((value, i) => changed[i] ?? value),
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
      `SELECT p.sku, m.quantity::int AS quantity, m.created_by, m.reason FROM stock_movements m
       JOIN products p USING (org_id, product_id)
       WHERE m.note = $1 ORDER BY p.sku`,
      [`Stock count import ${id.slice(0, 8)}`],
    ),
  );

describe("reading the CSV", () => {
  const header = "sku,counted_quantity";

  it("keeps commas and quotes inside a quoted field, and skips blank lines", () => {
    expect(parseCsv(`${header}\r\n"AB-1, ""x""",2\r\n\r\n`)).toEqual({
      rows: [{ n: 1, fields: ['AB-1, "x"', "2"] }],
    });
  });

  it.each([
    ["a wrong header", "date,customer\n1,2", "first line"],
    ["no rows", header, "no rows"],
    ["an open quote", `${header}\n"abc`, "never closed"],
    ["too many rows", `${header}\n${"a,1\n".repeat(501)}`, "at most 500"],
    ["a very long row", `${header}\n${"x".repeat(600)},1`, "longer than"],
  ])("refuses %s", (_name, text, said) => {
    expect((parseCsv(text) as { problem: string }).problem).toContain(said);
  });
});

describe("saving a message's rows", () => {
  it("saves good rows as count movements, and records why others failed", async () => {
    const id = await start(7);
    const outcome = await save(id, [
      row(1),
      row(2, { 0: "NOBODY-1" }),
      row(3, { 0: "RIVAL-SECRET" }), // the rival's product
      row(4, { 1: "abc" }),
      row(5, { 1: "-1" }),
      row(6, { 1: "1000000" }),
      { n: 7, fields: ["STAPLER"] },
    ]);
    expect(outcome).toBe("saved");
    expect(await orders(id)).toMatchObject([{ sku: "WB-MARK-6", created_by: "asha", reason: "count" }]);
    const found = await status(id);
    expect(found).toMatchObject({ status: "finished", saved: 1, failed: 6, not_written: 0 });
    expect(JSON.stringify(found!.failures)).toContain("no product has the SKU");
    expect(JSON.stringify(found!.failures)).not.toContain("Secret Widget");
  });

  it("skips a row that matches what is on hand, and a SKU counted twice in one message", async () => {
    const id = await start(3);
    await save(id, [row(1, { 0: "TAPE-6", 1: "55" }), row(2, { 0: "FLOOR-5L" }), row(3, { 0: "FLOOR-5L", 1: "600" })]);
    const found = (await status(id))!;
    expect(found).toMatchObject({ saved: 1, failed: 2 });
    expect(JSON.stringify(found.failures)).toContain("already has 55 on hand");
    expect(JSON.stringify(found.failures)).toContain("counted twice");
  });

  it("counts once when a message is delivered twice", async () => {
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
    await save(id, Array.from({ length: 40 }, (_, i) => row(i + 1, { 0: `NOBODY-${i % 15}` })));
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
