// Bulk imports through the real server: the tool, the queue's messages and the
// consumer, with real Postgres. The queue itself is stood in for, so each test
// decides when a message is delivered.
import { createExecutionContext, createMessageBatch, getQueueResult, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../../src/index";
import { GAVE_UP, NO_LONGER_ADMIN, NO_LONGER_MEMBER, OVER_PLAN } from "../../src/imports/consumer";
import type { PlanId } from "../../src/billing/plans";
import { CompanyUsage } from "../../src/state/company-usage";
import { tenantObjectName } from "../../src/tenancy/names";
import type { ImportMessage } from "../../src/imports/message";
import { driver } from "../../src/db";
import { callConfirmed, callTool } from "../client";
import { addMember, connect, signUp, type User } from "../oauth";
import { asOwner, createWorld, secretsOf, type Company } from "./world";

const QUEUE = "learn-mcp-step-21-dev-stock-imports";
const DEAD = `${QUEUE}-dlq`;

let alpha: Company;
let beta: Company;
let corp: Company;
const queued: ImportMessage[] = [];
beforeAll(async () => {
  ({ alpha, beta, corp } = await createWorld());
  // Enough products for the biggest import: each row counts a different one.
  for (const c of [alpha, beta, corp]) {
    const db = asOwner(c.database);
    await db.exec("BEGIN");
    await db.rows("SELECT set_config('app.tenant_id', $1, true)", [c.orgId]);
    await db.rows(
      `INSERT INTO products (org_id, sku, category_id, supplier_id, name, unit_cost, reorder_point, reorder_qty)
       SELECT $1, 'BULK-' || n, (SELECT min(category_id) FROM categories WHERE org_id = $1), 900, 'Bulk product ' || n, 1, 0, 1
       FROM generate_series(1, 130) AS n`,
      [c.orgId],
    );
    await db.exec("COMMIT");
  }
  vi.spyOn(env.STOCK_IMPORTS, "sendBatch").mockImplementation(async (messages) => {
    for (const { body } of messages as Iterable<{ body: ImportMessage }>) queued.push(structuredClone(body));
    return undefined as never;
  });
}, 90_000);
let counted = 10;
// A new count each test, so a product never already has the number counted.
beforeEach(() => void (queued.length = 0, counted++));

let sequence = 0;
/** Delivers messages to the Worker's queue handler and says what became of each. */
async function deliver(bodies: unknown[], queue = QUEUE) {
  const batch = createMessageBatch(
    queue,
    bodies.map((body) => ({ id: `m${++sequence}`, timestamp: new Date(), attempts: 1, body })),
  );
  const ctx = createExecutionContext();
  await worker.queue!(batch, env);
  return getQueueResult(batch, ctx);
}

/** A CSV of `count` good rows for this company: each counts a different product. */
const csv = (_c: Company, count: number) =>
  ["sku,counted_quantity", ...Array.from({ length: count }, (_, i) => `BULK-${i + 1},${counted}`), ""].join("\n");

async function start(c: Company, count: number, token = c.token) {
  const result = await callConfirmed("bulk_import_stock", { csv: csv(c, count) }, token);
  expect(result.isError, result.content[0]?.text).toBeFalsy();
  return result.structuredContent.import_id as string;
}

/** Counts an import's stock counts as the database's owner, in each company asked about. */
async function ordersOf(c: Company, importId: string) {
  const db = asOwner(c.database);
  await db.exec("BEGIN");
  await db.rows("SELECT set_config('app.tenant_id', $1, true)", [c.orgId]);
  const [found] = await db.rows("SELECT count(*)::int AS n FROM stock_movements WHERE org_id = $1 AND note = $2", [
    c.orgId,
    `Stock count import ${importId.slice(0, 8)}`,
  ]);
  await db.exec("COMMIT");
  return Number(found!.n);
}

const status = async (importId: string, token: string) =>
  (await callTool("get_import_status", { import_id: importId }, token)).structuredContent.import;

/** A second admin of a company, with their own connection. */
async function secondAdmin(c: Company): Promise<{ user: User; token: string }> {
  const user = await signUp("helper");
  await addMember(user.userId, c.orgId, "admin");
  const { token } = await connect(user, c.orgId);
  return { user, token };
}

const membership = (user: User, c: Company, sql: string) =>
  env.AUTH_DB.prepare(sql).bind(user.userId, c.orgId).run();

describe("a bulk import", { timeout: 60_000 }, () => {
  it("answers at once, sends rows in messages of 50 with the tenant envelope, then saves them", async () => {
    const id = await start(alpha, 120);
    expect(queued.map((m) => m.rows.length)).toEqual([50, 50, 20]);
    for (const message of queued) {
      expect(message).toMatchObject({ orgId: alpha.orgId, userId: alpha.owner.userId, importId: id });
      expect(message.requestId).toBe(queued[0]!.requestId);
    }
    expect(await status(id, alpha.token)).toMatchObject({ status: "running", saved: 0 });

    const result = await deliver(queued);
    expect(result.explicitAcks).toHaveLength(3);
    expect(await status(id, alpha.token)).toMatchObject({ status: "finished", saved: 120, failed: 0 });
    expect(await ordersOf(alpha, id)).toBe(120);
  });

  it("orders once when the queue delivers a message again", async () => {
    const id = await start(alpha, 3);
    await deliver(queued);
    await deliver(queued);
    expect(await ordersOf(alpha, id)).toBe(3);
  });

  it("writes an enterprise company's rows to its own database", async () => {
    const id = await start(corp, 2);
    await deliver(queued);
    expect(await ordersOf(corp, id)).toBe(2);
    expect(await ordersOf({ ...corp, database: "shared" }, id)).toBe(0);
  });

  it("is for admins only", async () => {
    const user = await signUp("clerk");
    await addMember(user.userId, alpha.orgId);
    const { token } = await connect(user, alpha.orgId);
    const result = await callConfirmed("bulk_import_stock", { csv: csv(alpha, 1) }, token);
    expect(result.content[0]?.text).toContain("403 Forbidden");
    expect(queued).toEqual([]);
  });
});

describe("tenant isolation of imports", { timeout: 60_000 }, () => {
  it("can't write into another company, whatever a message claims", async () => {
    const id = await start(alpha, 2);
    const real = queued[0]!;
    const forged = [
      { ...real, orgId: beta.orgId }, // another company, where this user is nobody
      { ...real, orgId: beta.orgId, userId: beta.owner.userId }, // its admin, but not its import
      { ...real, userId: beta.owner.userId }, // a stranger in this company
      { ...real, orgId: corp.orgId, userId: corp.owner.userId },
    ];
    const result = await deliver(forged);
    expect(result.explicitAcks).toHaveLength(forged.length);
    for (const c of [alpha, beta, corp]) expect(await ordersOf(c, id)).toBe(0);
    // None of it stopped or spoiled the real import.
    await deliver([real]);
    expect(await status(id, alpha.token)).toMatchObject({ status: "finished", saved: 2 });
  });

  it("shows an import to its company's admins, and to nobody in another company", async () => {
    const id = await start(alpha, 1);
    const colleague = await secondAdmin(alpha);
    expect(await status(id, colleague.token)).toMatchObject({ import_id: id });
    for (const token of [beta.token, corp.token]) {
      const result = await callTool("get_import_status", { import_id: id }, token);
      expect(result.structuredContent.import).toBeNull();
      expect(JSON.stringify(result)).not.toMatch(secretsOf(alpha));
    }
  });
});

describe("authority at run time", { timeout: 60_000 }, () => {
  it.each([
    ["removed", 'DELETE FROM "member" WHERE "userId" = ? AND "organizationId" = ?', NO_LONGER_MEMBER],
    ["demoted", `UPDATE "member" SET "role" = 'member' WHERE "userId" = ? AND "organizationId" = ?`, NO_LONGER_ADMIN],
  ])("refuses the remaining batches of a user %s mid-import", async (_what, sql, reason) => {
    const helper = await secondAdmin(alpha);
    const id = await start(alpha, 120, helper.token);
    await deliver([queued[0]]);
    expect(await ordersOf(alpha, id)).toBe(50);

    await membership(helper.user, alpha, sql);
    const result = await deliver(queued.slice(1));
    expect(result.explicitAcks).toHaveLength(2);
    expect(await ordersOf(alpha, id)).toBe(50);

    const db = asOwner("shared");
    await db.exec("BEGIN");
    await db.rows("SELECT set_config('app.tenant_id', $1, true)", [alpha.orgId]);
    const [stopped] = await db.rows("SELECT refused_reason FROM imports WHERE import_id = $1::uuid", [id]);
    await db.exec("COMMIT");
    expect(stopped!.refused_reason).toBe(reason);
  });

  it("stops the remaining batches when the subscription is cancelled mid-import", async () => {
    const id = await start(alpha, 120);
    await deliver([queued[0]]);
    expect(await ordersOf(alpha, id)).toBe(50);

    // Earlier this month the company imported more on Team. Then Stripe says the
    // subscription ended, so the company is on Free, already over its 200 rows.
    const usage = env.COMPANY_USAGE.getByName(tenantObjectName.forCompany(alpha));
    expect((await usage.reserve({ importRows: 300 })).allowed).toBe(true);
    const plan = vi.spyOn(CompanyUsage.prototype as unknown as { plan: () => PlanId }, "plan");
    plan.mockReturnValue("free");
    try {
      const result = await deliver(queued.slice(1));
      expect(result.explicitAcks).toHaveLength(2);
    } finally {
      plan.mockReturnValue("team");
    }
    expect(await ordersOf(alpha, id)).toBe(50);

    const db = asOwner("shared");
    await db.exec("BEGIN");
    await db.rows("SELECT set_config('app.tenant_id', $1, true)", [alpha.orgId]);
    const [stopped] = await db.rows("SELECT refused_reason FROM imports WHERE import_id = $1::uuid", [id]);
    await db.exec("COMMIT");
    expect(stopped!.refused_reason).toBe(OVER_PLAN);
  });
});

describe("failures", { timeout: 60_000 }, () => {
  it("retries a message when the database can't be reached", async () => {
    const id = await start(alpha, 1);
    const working = vi.mocked(driver.open).getMockImplementation()!;
    vi.mocked(driver.open).mockImplementation(() => {
      throw new Error("unreachable");
    });
    const result = await deliver(queued).finally(() => void vi.mocked(driver.open).mockImplementation(working));
    expect(result.explicitAcks).toEqual([]);
    expect(result.retryMessages).toHaveLength(1);
    await deliver(queued);
    expect(await ordersOf(alpha, id)).toBe(1);
  });

  it("finishes an import whose message reached the dead-letter queue", async () => {
    const id = await start(alpha, 2);
    await deliver(queued, DEAD);
    const found = await status(id, alpha.token);
    expect(found).toMatchObject({ status: "finished", saved: 0, failed: 2 });
    expect(found.failures[0].reason).toBe(GAVE_UP);
    // A late copy on the first queue changes nothing.
    await deliver(queued);
    expect(await ordersOf(alpha, id)).toBe(0);
  });

  it("drops a message that isn't an import", async () => {
    const result = await deliver([{ hello: "there" }]);
    expect(result.explicitAcks).toHaveLength(1);
  });

  it("stops an import that couldn't be queued", async () => {
    vi.mocked(env.STOCK_IMPORTS.sendBatch).mockRejectedValueOnce(new Error("Too Many Requests"));
    const result = await callConfirmed("bulk_import_stock", { csv: csv(alpha, 1) }, alpha.token);
    expect(result.isError).toBe(true);
    const latest = await callTool("get_import_status", {}, alpha.token);
    expect(latest.structuredContent.import).toMatchObject({ status: "refused", saved: 0 });
  });
});

describe("a stalled import", { timeout: 60_000 }, () => {
  // The tests above spend most of each owner's 20 writes a minute, so these start with a clean count.
  beforeAll(async () => {
    for (const c of [alpha, beta]) {
      const state = env.USER_STATE.getByName(tenantObjectName({ orgId: c.orgId, userId: c.owner.userId }));
      await runInDurableObject(state, (_object, ctx) => ctx.storage.kv.delete("writes"));
    }
  });

  /** Makes an import look quiet for an hour, as the database's owner. */
  async function backdate(c: Company, importId: string) {
    const db = asOwner(c.database);
    await db.exec("BEGIN");
    await db.rows("SELECT set_config('app.tenant_id', $1, true)", [c.orgId]);
    await db.rows(
      "UPDATE imports SET created_at = now() - interval '1 hour', queued_at = now() - interval '1 hour' WHERE org_id = $1 AND import_id = $2::uuid",
      [c.orgId, importId],
    );
    await db.exec("COMMIT");
  }

  it("is resumed by the admin who started it: only the lost rows go back on the queue", async () => {
    const id = await start(alpha, 60);
    // The first message arrives; the second is lost on the way.
    const [first] = queued.splice(0);
    await deliver([first]);
    expect(await callTool("resume_import", { import_id: id }, alpha.token)).toMatchObject({ isError: true });
    await backdate(alpha, id);
    expect(await status(id, alpha.token)).toMatchObject({ status: "stalled", saved: 50, not_written: 10 });

    const resumed = await callTool("resume_import", { import_id: id }, alpha.token);
    expect(resumed.structuredContent).toEqual({ import_id: id, queued_rows: 10 });
    expect(queued.map((m) => m.rows.map((r) => r.n))).toEqual([[51, 52, 53, 54, 55, 56, 57, 58, 59, 60]]);
    expect(queued[0]).toMatchObject({ orgId: alpha.orgId, userId: alpha.owner.userId, importId: id });
    expect(await status(id, alpha.token)).toMatchObject({ status: "running" });
    await deliver(queued);
    expect(await status(id, alpha.token)).toMatchObject({ status: "finished", saved: 60 });
    expect(await ordersOf(alpha, id)).toBe(60);
  });

  it("can't be resumed by another admin, by a member, or from another company", async () => {
    const id = await start(alpha, 2);
    queued.length = 0;
    await backdate(alpha, id);
    const helper = await secondAdmin(alpha);
    const member = await signUp("clerk");
    await addMember(member.userId, alpha.orgId, "member");
    const { token: memberToken } = await connect(member, alpha.orgId);
    for (const token of [helper.token, memberToken, beta.token]) {
      const result = await callTool("resume_import", { import_id: id }, token);
      expect(result.isError).toBe(true);
    }
    expect(queued).toEqual([]);
    expect(await ordersOf(alpha, id)).toBe(0);
  });
});
