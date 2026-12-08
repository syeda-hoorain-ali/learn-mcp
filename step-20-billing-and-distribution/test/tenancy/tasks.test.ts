// Reports as MCP tasks, through the real server and the real Workflow engine,
// with real Postgres: the lifecycle, confirming, cancelling, and who may do what.
import { introspectWorkflow } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { CANCELLED } from "../../src/reports/service";
import { DECLINED, NOT_CONFIRMED, STARTER_GONE_WAITING } from "../../src/reports/workflow";
import { CONFIRM_KEY, TASKS } from "../../src/tasks/protocol";
import { NO_TASK } from "../../src/tasks/register";
import { callTool, rpc } from "../client";
import { addMember, connect, signUp, type User } from "../oauth";
import { asOwner, createWorld, secretsOf, type Company } from "./world";

/** An app with Tasks that can show a form. */
const APP = { extensions: { [TASKS]: {} }, elicitation: { form: {} } };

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
  year = await owned(alpha, async (db) => {
    const [found] = await db.rows(
      `SELECT extract(year FROM order_date)::int AS year FROM orders WHERE org_id = $1
       GROUP BY 1 ORDER BY count(*) DESC LIMIT 1`,
      [alpha.orgId],
    );
    return Number(found!.year);
  });
}, 90_000);
afterEach(() => vi.mocked(env.SALES_REPORT.get).mockRestore?.());

const task = (method: "get" | "cancel" | "update", params: Record<string, unknown>, token: string) =>
  rpc(`tasks/${method}`, params, token, APP);
const get = async (taskId: string, token: string) => (await task("get", { taskId }, token)).result;
const confirm = (taskId: string, token: string, answer: unknown = { action: "accept", content: { confirm: true } }) =>
  task("update", { taskId, inputResponses: { [CONFIRM_KEY]: answer } }, token);
const until = (taskId: string, token: string, wanted: (found: any) => boolean) =>
  vi.waitFor(
    async () => {
      const found = await get(taskId, token);
      expect(wanted(found), JSON.stringify(found)).toBe(true);
      return found;
    },
    { timeout: 30_000, interval: 200 },
  );
const awaitingApproval = (found: any) => found.status === "working" && /approve/.test(found.statusMessage);

async function generate(token: string, args: Record<string, unknown> = { from_year: year }) {
  const reply = await rpc("tools/call", { name: "generate_sales_report", arguments: args }, token, APP);
  expect(reply.result?.isError, JSON.stringify(reply)).toBeFalsy();
  return reply.result;
}
const severalYears = () => ({ from_year: year - 1, to_year: year });

async function colleague(c: Company, role: "admin" | "member"): Promise<{ user: User; token: string }> {
  const user = await signUp("colleague");
  await addMember(user.userId, c.orgId, role);
  const { token } = await connect(user, c.orgId);
  return { user, token };
}
const remove = (userId: string, c: Company) =>
  env.AUTH_DB.prepare('DELETE FROM "member" WHERE "userId" = ? AND "organizationId" = ?').bind(userId, c.orgId).run();

const runStatus = async (id: string) => (await (await env.SALES_REPORT.get(id)).status()).status;
const row = (c: Company, id: string) =>
  owned(c, async (db) => (await db.rows("SELECT status, reason, summary FROM reports WHERE report_id = $1::uuid", [id]))[0]);

describe("a report as a task", { timeout: 60_000 }, () => {
  it("is offered in discovery", async () => {
    const { result } = await rpc("server/discover", {}, alpha.token);
    expect(result.capabilities.extensions[TASKS]).toEqual({});
  });

  it("returns a handle at once, works, and completes with the report once approved", async () => {
    const created = await generate(alpha.token);
    expect(created).toMatchObject({ resultType: "task", status: "working", ttlMs: null });
    expect(created.taskId).toBe(created.structuredContent.run_id);
    expect(Date.parse(created.createdAt)).not.toBeNaN();

    await until(created.taskId, alpha.token, awaitingApproval);
    await callTool("approve_report", { run_id: created.taskId }, alpha.token);
    const done = await until(created.taskId, alpha.token, (found) => found.status === "completed");
    expect(done.result.structuredContent.report).toMatchObject({ status: "published", summary: { year } });
    expect(done.result.content[0].text).toContain("revenue");
  });

  it("is an ordinary result in an app without Tasks", async () => {
    const result = await callTool("generate_sales_report", { from_year: year }, alpha.token);
    expect(result).not.toHaveProperty("taskId");
    expect(result.content[0]?.text).toContain("get_report_status");
  });

  it("refuses the task methods to an app that didn't declare Tasks", async () => {
    for (const method of ["tasks/get", "tasks/cancel", "tasks/update"]) {
      const { error } = await rpc(method, { taskId: crypto.randomUUID() }, alpha.token);
      expect(error?.code, method).toBe(-32021);
    }
  });

  it("fails the task when the run fails", async () => {
    await using runs = await introspectWorkflow(env.SALES_REPORT);
    await runs.modifyAll(async (m) => {
      await m.disableRetryDelays();
      await m.mockStepError({ name: "save report" }, new Error("still down"));
    });
    // A person of their own: asking again for a year with a report still being
    // built returns that report, and an earlier test may have left one.
    const { token } = await colleague(alpha, "admin");
    const { taskId } = await generate(token);
    const found = await until(taskId, token, (t) => t.status === "failed");
    expect(found.error.message).toContain('"save report"');
  });
});

describe("a report over several years", { timeout: 60_000 }, () => {
  it("asks its starter to confirm, stating the size, then covers both years", async () => {
    const { taskId, status } = await generate(alpha.token, severalYears());
    expect(status).toBe("input_required");
    const asked = await get(taskId, alpha.token);
    const request = asked.inputRequests[CONFIRM_KEY];
    expect(request.method).toBe("elicitation/create");
    expect(request.params.message).toMatch(new RegExp(`2 years \\(${year - 1} to ${year}\\), \\d+ orders`));

    expect((await confirm(taskId, alpha.token)).error).toBeUndefined();
    await until(taskId, alpha.token, awaitingApproval);
    expect((await row(alpha, taskId))!.summary).toMatchObject({ year: year - 1, to_year: year });
  });

  it.each([
    ["declined", { action: "decline" }],
    ["accepted without ticking the box", { action: "accept", content: { confirm: false } }],
  ])("is cancelled when %s", async (_how, answer) => {
    const { taskId } = await generate(alpha.token, severalYears());
    await confirm(taskId, alpha.token, answer);
    const found = await until(taskId, alpha.token, (t) => t.status === "cancelled");
    expect(found.statusMessage).toBe(DECLINED);
  });

  it("expires when nobody answers", async () => {
    await using runs = await introspectWorkflow(env.SALES_REPORT);
    await runs.modifyAll((m) => m.forceEventTimeout({ name: "wait for confirmation" }));
    const { taskId } = await generate(alpha.token, severalYears());
    const found = await until(taskId, alpha.token, (t) => t.status === "failed");
    expect(found.statusMessage).toBe(NOT_CONFIRMED);
  });

  it("can be answered only by its starter, not even by an admin", async () => {
    const clerk = await colleague(alpha, "member");
    const { taskId } = await generate(clerk.token, severalYears());
    const seenByAdmin = await get(taskId, alpha.token);
    expect(seenByAdmin.inputRequests).toBeUndefined();
    expect((await confirm(taskId, alpha.token)).error?.message).toContain("Only the user who started");
    expect(await row(alpha, taskId)).toMatchObject({ status: "awaiting_confirmation" });
  });

  it("is refused in an app that can't ask the user", async () => {
    for (const capabilities of [{}, { extensions: { [TASKS]: {} } }]) {
      const { result } = await rpc(
        "tools/call",
        { name: "generate_sales_report", arguments: severalYears() },
        alpha.token,
        capabilities,
      );
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("Nothing was started");
    }
  });
});

describe("cancelling", { timeout: 60_000 }, () => {
  it("terminates the Workflow run, and nothing is published afterwards", async () => {
    const { taskId } = await generate(alpha.token);
    await until(taskId, alpha.token, awaitingApproval);
    expect((await task("cancel", { taskId }, alpha.token)).error).toBeUndefined();

    await vi.waitFor(async () => expect(await runStatus(taskId)).toBe("terminated"), { timeout: 20_000 });
    expect(await get(taskId, alpha.token)).toMatchObject({ status: "cancelled", statusMessage: CANCELLED });
    const late = await callTool("approve_report", { run_id: taskId }, alpha.token);
    expect(late.content[0]?.text).toContain("Nothing was approved");
  });

  it("leaves a finished report as it is", async () => {
    const { taskId } = await generate(alpha.token);
    await until(taskId, alpha.token, awaitingApproval);
    await callTool("approve_report", { run_id: taskId }, alpha.token);
    await until(taskId, alpha.token, (t) => t.status === "completed");
    expect((await task("cancel", { taskId }, alpha.token)).error).toBeUndefined();
    expect(await get(taskId, alpha.token)).toMatchObject({ status: "completed" });
  });
});

describe("tenant isolation of tasks", { timeout: 60_000 }, () => {
  // A fresh admin, so the changes made above don't count against these tests.
  let boss: string;
  beforeAll(async () => {
    boss = (await colleague(alpha, "admin")).token;
  });

  it("answers another company's task id exactly like a made-up one, for get, update and cancel", async () => {
    const { taskId } = await generate(boss, severalYears());
    for (const token of [beta.token, corp.token]) {
      for (const id of [taskId, crypto.randomUUID(), "not-an-id"]) {
        for (const reply of [
          await task("get", { taskId: id }, token),
          await task("cancel", { taskId: id }, token),
          await confirm(id, token),
        ]) {
          expect(reply.error).toMatchObject({ code: -32602, message: NO_TASK });
          expect(JSON.stringify(reply)).not.toMatch(secretsOf(alpha));
        }
      }
    }
    expect(await row(alpha, taskId)).toMatchObject({ status: "awaiting_confirmation" });
    expect(await runStatus(taskId)).not.toBe("terminated");
  });

  it("hides a colleague's task from a member", async () => {
    const clerk = await colleague(alpha, "member");
    const { taskId } = await generate(boss, severalYears());
    expect((await task("cancel", { taskId }, clerk.token)).error?.message).toBe(NO_TASK);
  });
});

describe("authority while a task waits", { timeout: 60_000 }, () => {
  let boss: string;
  beforeAll(async () => {
    boss = (await colleague(alpha, "admin")).token;
  });

  it("cancels instead of continuing when the user is removed before the answer arrives", async () => {
    const clerk = await colleague(alpha, "member");
    const { taskId } = await generate(clerk.token, severalYears());
    // Removed after the server accepted the answer, before the run saw it.
    const getRun = env.SALES_REPORT.get.bind(env.SALES_REPORT);
    vi.spyOn(env.SALES_REPORT, "get").mockImplementation(async (id) => {
      const run = await getRun(id);
      return {
        id,
        status: () => run.status(),
        terminate: () => run.terminate(),
        sendEvent: async (event: { type: string; payload: unknown }) => {
          await remove(clerk.user.userId, alpha);
          await run.sendEvent(event);
        },
      } as unknown as WorkflowInstance;
    });
    expect((await confirm(taskId, clerk.token)).error).toBeUndefined();
    const found = await until(taskId, boss, (t) => t.status === "cancelled");
    expect(found.statusMessage).toBe(STARTER_GONE_WAITING);
    expect((await row(alpha, taskId))!.summary).toBeNull();
  });

  it("cancels a waiting task whose user has left, as soon as an admin looks", async () => {
    const clerk = await colleague(alpha, "member");
    const { taskId } = await generate(clerk.token, severalYears());
    await remove(clerk.user.userId, alpha);
    expect(await get(taskId, boss)).toMatchObject({ status: "cancelled", statusMessage: STARTER_GONE_WAITING });
    await vi.waitFor(async () => expect(await runStatus(taskId)).toBe("terminated"), { timeout: 20_000 });
  });
});
