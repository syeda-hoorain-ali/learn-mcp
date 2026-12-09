// Sales reports through the real server and the real Workflow engine, with real
// Postgres: starting, waiting for approval, publishing, retries and refusals.
import { introspectWorkflow } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { APPROVER_NOT_ADMIN, NOT_APPROVED, OVER_PLAN, STARTER_GONE } from "../../src/reports/workflow";
import type { PlanId } from "../../src/billing/plans";
import { CompanyUsage } from "../../src/state/company-usage";
import { tenantObjectName } from "../../src/tenancy/names";
import { callTool } from "../client";
import { addMember, connect, signUp, type User } from "../oauth";
import { asOwner, createWorld, secretsOf, type Company } from "./world";

let alpha: Company;
let beta: Company;
let corp: Company;
let year: number;

async function owned<R>(c: Company, run: (db: ReturnType<typeof asOwner>) => Promise<R>): Promise<R> {
  const db = asOwner(c.database);
  await db.exec("BEGIN");
  await db.rows("SELECT set_config('app.tenant_id', $1, true)", [c.orgId]);
  const result = await run(db);
  await db.exec("COMMIT");
  return result;
}

beforeAll(async () => {
  ({ alpha, beta, corp } = await createWorld());
  // The year with the most orders, so the report reads more than one page if any does.
  year = await owned(alpha, async (db) => {
    const [found] = await db.rows(
      `SELECT extract(year FROM order_date)::int AS year FROM orders WHERE org_id = $1
       GROUP BY 1 ORDER BY count(*) DESC LIMIT 1`,
      [alpha.orgId],
    );
    return Number(found!.year);
  });
}, 90_000);
afterEach(() => {
  vi.mocked(env.SALES_REPORT.get).mockRestore?.();
  vi.mocked(env.SALES_REPORT.create).mockRestore?.();
});

async function start(token: string, about = year) {
  const result = await callTool("start_sales_report", { year: about }, token);
  expect(result.isError, result.content[0]?.text).toBeFalsy();
  return result.structuredContent.run_id as string;
}
const look = async (id: string, token: string) =>
  (await callTool("get_report_status", { run_id: id }, token)).structuredContent.report;
const until = (id: string, token: string, status: string) =>
  vi.waitFor(
    async () => {
      const found = await look(id, token);
      expect(found?.status).toBe(status);
      return found;
    },
    { timeout: 30_000, interval: 200 },
  );
const approve = (id: string, token: string) => callTool("approve_report", { run_id: id }, token);

async function colleague(c: Company, role: "admin" | "member"): Promise<{ user: User; token: string }> {
  const user = await signUp("colleague");
  await addMember(user.userId, c.orgId, role);
  const { token } = await connect(user, c.orgId);
  return { user, token };
}
const remove = (userId: string, c: Company) =>
  env.AUTH_DB.prepare('DELETE FROM "member" WHERE "userId" = ? AND "organizationId" = ?').bind(userId, c.orgId).run();
const demote = (userId: string, c: Company) =>
  env.AUTH_DB.prepare(`UPDATE "member" SET "role" = 'member' WHERE "userId" = ? AND "organizationId" = ?`)
    .bind(userId, c.orgId)
    .run();

/** Runs something after approve_report has sent its event but before the run sees it. */
function betweenApprovalAndPublish(change: () => Promise<unknown>) {
  const get = env.SALES_REPORT.get.bind(env.SALES_REPORT);
  vi.spyOn(env.SALES_REPORT, "get").mockImplementation(async (id) => {
    const run = await get(id);
    return {
      id,
      status: () => run.status(),
      sendEvent: async (event: { type: string; payload: unknown }) => {
        await change();
        await run.sendEvent(event);
      },
    } as unknown as WorkflowInstance;
  });
}

describe("a sales report", { timeout: 60_000 }, () => {
  it("is built in the background, waits for approval, then is published", async () => {
    const id = await start(alpha.token);
    const waiting = await until(id, alpha.token, "awaiting_approval");
    const expected = await owned(alpha, async (db) => {
      const [found] = await db.rows(
        `SELECT count(DISTINCT o.order_id)::int AS orders, sum(i.quantity)::int AS units,
                sum(i.quantity * i.unit_price)::float8 AS revenue
         FROM orders o JOIN order_items i USING (org_id, order_id)
         WHERE o.org_id = $1 AND extract(year FROM o.order_date) = $2`,
        [alpha.orgId, year],
      );
      return found!;
    });
    expect(waiting.summary).toMatchObject({ year, orders: expected.orders, units: expected.units });
    expect(waiting.summary.revenue).toBeCloseTo(Number(expected.revenue), 2);
    expect(waiting.summary.top_products.length).toBeGreaterThan(0);

    expect((await approve(id, alpha.token)).isError).toBeFalsy();
    await until(id, alpha.token, "published");
    const again = await approve(id, alpha.token);
    expect(again.content[0]?.text).toContain("Nothing was approved");
  });

  it("can be started by a member, but approved only by an admin", async () => {
    const clerk = await colleague(alpha, "member");
    const theirs = await start(clerk.token);
    await until(theirs, clerk.token, "awaiting_approval");
    expect((await approve(theirs, clerk.token)).content[0]?.text).toContain("403 Forbidden");

    // A member sees only their own, an admin sees both.
    const owners = await start(alpha.token);
    expect(await look(owners, clerk.token)).toBeNull();
    expect(await look(theirs, alpha.token)).toMatchObject({ started_by_you: false });
    await until(owners, alpha.token, "awaiting_approval");
  });
});

describe("tenant isolation of reports", { timeout: 60_000 }, () => {
  it("lets no other company see or approve a run", async () => {
    const id = await start(alpha.token);
    await until(id, alpha.token, "awaiting_approval");
    for (const token of [beta.token, corp.token]) {
      for (const result of [
        await callTool("get_report_status", { run_id: id }, token),
        await approve(id, token),
      ]) {
        expect(result.content[0]?.text).toContain("no report with that id");
        expect(JSON.stringify(result)).not.toMatch(secretsOf(alpha));
      }
    }
    expect(await look(id, alpha.token)).toMatchObject({ status: "awaiting_approval" });
  });

  it("keeps an enterprise company's report in its own database", async () => {
    const id = await start(corp.token);
    await until(id, corp.token, "awaiting_approval");
    const count = async (c: Company) =>
      owned(c, async (db) => (await db.rows("SELECT 1 FROM reports WHERE report_id = $1::uuid", [id])).length);
    expect(await count(corp)).toBe(1);
    expect(await count({ ...corp, database: "shared" })).toBe(0);
  });

  it("writes nothing for a run whose parameters claim someone else's report", async () => {
    const id = await start(alpha.token);
    await until(id, alpha.token, "awaiting_approval");
    await using runs = await introspectWorkflow(env.SALES_REPORT);
    await runs.modifyAll((m) => m.disableRetryDelays());
    await env.SALES_REPORT.create({
      id: crypto.randomUUID(),
      params: { orgId: beta.orgId, userId: beta.owner.userId, requestId: "forged", reportId: id, year },
    });
    const [forged] = await runs.get();
    await forged!.waitForStatus("errored");
    expect(await look(id, alpha.token)).toMatchObject({ status: "awaiting_approval" });
    expect(await look(id, beta.token)).toBeNull();
  });
});

describe("authority at run time", { timeout: 60_000 }, () => {
  it.each([
    ["demoted", demote],
    ["removed", remove],
  ])("does not publish when the approver is %s between approval and publish", async (_what, change) => {
    const boss = await colleague(alpha, "admin");
    const id = await start(alpha.token);
    await until(id, alpha.token, "awaiting_approval");
    betweenApprovalAndPublish(() => change(boss.user.userId, alpha));
    expect((await approve(id, boss.token)).isError).toBeFalsy();
    expect(await until(id, alpha.token, "refused")).toMatchObject({ reason: APPROVER_NOT_ADMIN, summary: null });
  });

  it("does not publish when the starter has left the company", async () => {
    const clerk = await colleague(alpha, "member");
    const id = await start(clerk.token);
    await until(id, alpha.token, "awaiting_approval");
    await remove(clerk.user.userId, alpha);
    await approve(id, alpha.token);
    expect(await until(id, alpha.token, "refused")).toMatchObject({ reason: STARTER_GONE });
  });

  it("does not build a queued report once the subscription is cancelled", async () => {
    // Earlier this month the company used more report years than Free allows.
    const usage = env.COMPANY_USAGE.getByName(tenantObjectName.forCompany(alpha));
    expect((await usage.reserve({ reportYears: 5 })).allowed).toBe(true);
    // The call is counted on Team; by the time the run starts, Stripe has ended
    // the subscription, so the company is on Free and over its limit.
    const plan = vi.spyOn(CompanyUsage.prototype as unknown as { plan: () => PlanId }, "plan");
    plan.mockReturnValueOnce("team").mockReturnValue("free");
    try {
      const id = await start(alpha.token);
      expect(await until(id, alpha.token, "refused")).toMatchObject({ reason: OVER_PLAN });
    } finally {
      plan.mockReturnValue("team");
    }
  });
});

describe("failures", { timeout: 60_000 }, () => {
  it("retries a failed step and carries on", async () => {
    await using runs = await introspectWorkflow(env.SALES_REPORT);
    await runs.modifyAll(async (m) => {
      await m.disableRetryDelays();
      await m.mockStepError({ name: "read page 1" }, new Error("lost connection"), 2);
    });
    const id = await start(alpha.token);
    await until(id, alpha.token, "awaiting_approval");
  });

  it("marks the report failed, saying where, when a step never works", async () => {
    await using runs = await introspectWorkflow(env.SALES_REPORT);
    await runs.modifyAll(async (m) => {
      await m.disableRetryDelays();
      await m.mockStepError({ name: "save report" }, new Error("still down"));
    });
    const id = await start(alpha.token);
    const found = await until(id, alpha.token, "failed");
    expect(found.reason).toContain('"save report"');
  });

  it("expires a report nobody approves", async () => {
    await using runs = await introspectWorkflow(env.SALES_REPORT);
    await runs.modifyAll((m) => m.forceEventTimeout({ name: "wait for approval" }));
    const id = await start(alpha.token);
    expect(await until(id, alpha.token, "expired")).toMatchObject({ reason: NOT_APPROVED });
  });

  it("says so when the run couldn't be started", async () => {
    vi.spyOn(env.SALES_REPORT, "create").mockRejectedValueOnce(new Error("Too Many Requests"));
    const result = await callTool("start_sales_report", { year }, alpha.token);
    expect(result.isError).toBe(true);
    const latest = await callTool("get_report_status", {}, alpha.token);
    expect(latest.structuredContent.report).toMatchObject({ status: "failed" });
  });
});

describe("a repeated or lost start", { timeout: 60_000 }, () => {
  it("returns the report still being built instead of starting another", async () => {
    // The run is never created, so the report stays "running" for as long as
    // the grace period lasts. That makes "still being built" certain.
    vi.spyOn(env.SALES_REPORT, "create").mockResolvedValue({ id: "none" } as never);
    const boss = await colleague(alpha, "admin");
    const first = await callTool("start_sales_report", { year }, boss.token);
    const second = await callTool("start_sales_report", { year }, boss.token);
    expect(first.isError, first.content[0]?.text).toBeFalsy();
    expect(second.structuredContent.run_id).toBe(first.structuredContent.run_id);
    expect(second.content[0]?.text).toContain("already open");
  });

  it("starts a new one once the earlier one is ready to approve", async () => {
    const boss = await colleague(alpha, "admin");
    const first = await start(boss.token);
    await until(first, boss.token, "awaiting_approval");
    const second = await start(boss.token);
    expect(second).not.toBe(first);
  });

  it("keeps one user's open report from being handed to another", async () => {
    const one = await colleague(alpha, "member");
    const two = await colleague(alpha, "member");
    vi.spyOn(env.SALES_REPORT, "create").mockResolvedValue({ id: "none" } as never);
    const a = await callTool("start_sales_report", { year }, one.token);
    const b = await callTool("start_sales_report", { year }, two.token);
    expect(b.structuredContent.run_id).not.toBe(a.structuredContent.run_id);
  });

  it("closes a report whose run never existed, instead of leaving it running", async () => {
    const boss = await colleague(alpha, "admin");
    // The report was saved, then the Worker stopped before it created the run.
    const id = crypto.randomUUID();
    await owned(alpha, (db) =>
      db.rows(
        `INSERT INTO reports (org_id, report_id, created_by, year, status, progress, created_at, updated_at)
         VALUES ($1, $2::uuid, $3, $4, 'running', 'Waiting to start', now() - interval '5 minutes', now() - interval '5 minutes')`,
        [alpha.orgId, id, boss.user.userId, year],
      ),
    );
    expect(await look(id, boss.token)).toMatchObject({ status: "failed", reason: expect.stringContaining("never started") });
  });

  it("leaves a report that was only just saved, because its run may be about to exist", async () => {
    const boss = await colleague(alpha, "admin");
    const id = crypto.randomUUID();
    await owned(alpha, (db) =>
      db.rows(
        `INSERT INTO reports (org_id, report_id, created_by, year, status, progress) VALUES ($1, $2::uuid, $3, $4, 'running', 'Waiting to start')`,
        [alpha.orgId, id, boss.user.userId, year],
      ),
    );
    expect(await look(id, boss.token)).toMatchObject({ status: "running" });
  });
});
