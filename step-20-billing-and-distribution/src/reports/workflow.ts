// The year-end report, as a Workflow: named steps whose results are saved, so a
// crash, a redeploy or a failed step doesn't start the job again. It runs with
// no request and no token, so before each write it checks the people again.
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import type { Query } from "../db";
import { resolveTenant } from "../tenant";
import { tenantKey } from "../tenancy/names";
import { databaseFor, directory } from "../tenancy/router";
import {
  APPROVAL,
  approvalSchema,
  CONFIRMATION,
  confirmationSchema,
  reportParams,
  type Approval,
  type Confirmation,
  type ReportParams,
} from "./params";
import {
  confirmReport,
  endReport,
  findReport,
  newestOrder,
  orderPage,
  publish,
  saveSummary,
  setProgress,
} from "./store";
import { summarise, totalsOf, type PageTotals } from "./summary";
import { planAllows } from "../state/company-usage";

export const OVER_PLAN =
  "Stopped: the company's plan changed and this month's report-years are now over its limit, so the report was not built.";

export const PAGE_SIZE = 100;
// The free plan limits how many connections one run may open.
export const MAX_PAGES = 40;
export const APPROVAL_TIMEOUT = "7 days";
export const CONFIRMATION_TIMEOUT = "1 day";

export const STARTER_GONE = "Refused: the user who started this report is no longer a member of the company.";
export const APPROVER_NOT_ADMIN = "Refused: the person who approved this report is no longer a company admin.";
export const NOT_APPROVED = "Expired: no admin approved it within 7 days. Start a new report.";
export const STARTER_GONE_WAITING =
  "Cancelled: the user who started this report is no longer a member of the company, so it did not go ahead.";
export const DECLINED = "Cancelled: it wasn't confirmed.";
export const NOT_CONFIRMED = "Expired: nobody confirmed it within a day. Start a new report.";
export const TOO_LARGE = `That report has more than ${PAGE_SIZE * MAX_PAGES} orders, which is more than one report can read.`;

const STEP = { retries: { limit: 4, delay: "10 seconds", backoff: "exponential" }, timeout: "1 minute" } as const;

/** Reads the membership now, not as it was when the run began. */
const memberNow = (env: Env, orgId: string, userId: string) => resolveTenant(env, { sub: userId, org_id: orgId });

async function inReportDatabase<Result>(env: Env, orgId: string, run: (query: Query) => Promise<Result>) {
  const placement = await directory.placementOf(env, orgId);
  return databaseFor(env, { orgId, ...placement })(run);
}

/** Cloudflare keeps a step's error, and a database's message can quote a row. */
async function quietly<Result>(run: () => Promise<Result>): Promise<Result> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof NonRetryableError) throw error;
    const { code, name } = error as { code?: string; name?: string };
    throw new Error(`The database step failed: ${code ?? name ?? "unknown error"}`);
  }
}

export async function runReport(env: Env, params: ReportParams, step: WorkflowStep): Promise<{ status: string }> {
  const { orgId, userId, reportId, year, toYear } = params;
  const log = tenantKey(params, "report", reportId, params.requestId);
  let current = "";
  const named = <Result extends Rpc.Serializable<Result>>(name: string, run: () => Promise<Result>) => {
    current = name;
    return step.do(name, STEP, () => quietly(run));
  };
  const write = (run: (query: Query) => Promise<unknown>) => inReportDatabase(env, orgId, run);

  try {
    // Only reads and a progress line, so running it again changes nothing.
    const start = await named("start", async () => {
      if (!(await memberNow(env, orgId, userId))) {
        // Not yet confirmed is not yet begun, so it is cancelled rather than refused.
        await write((query) =>
          toYear
            ? endReport(query, orgId, reportId, "cancelled", STARTER_GONE_WAITING)
            : endReport(query, orgId, reportId, "refused", STARTER_GONE),
        );
        return { upTo: null };
      }
      // The plan, now: a cancelled subscription stops a report not yet built.
      if (!(await planAllows(env, orgId, "reportYears"))) {
        await write((query) => endReport(query, orgId, reportId, "refused", OVER_PLAN));
        return { upTo: null };
      }
      return inReportDatabase(env, orgId, async (query) => {
        // The report must be this company's, started by this user, for these years.
        const report = await findReport(query, orgId, { reportId, ownedBy: userId });
        if (!report || report.year !== year || (report.to_year ?? undefined) !== toYear) {
          throw new NonRetryableError("No such report for this company and user");
        }
        // Changes nothing while the report still waits to be confirmed.
        await setProgress(query, orgId, reportId, "Reading the year's orders");
        return { upTo: await newestOrder(query, orgId) };
      });
    });
    if (start.upTo === null) return { status: "refused" };
    const upTo = start.upTo;

    // A report over several years waits here for its starter's answer.
    if (toYear) {
      current = "wait for confirmation";
      let answered: unknown;
      try {
        const event = await step.waitForEvent<Confirmation>("wait for confirmation", {
          type: CONFIRMATION,
          timeout: CONFIRMATION_TIMEOUT,
        });
        answered = event.payload;
      } catch (error) {
        console.log(`${log} no confirmation: ${(error as Error).name}`);
        await named("mark unconfirmed", async () => {
          await write((query) => endReport(query, orgId, reportId, "expired", NOT_CONFIRMED));
          return true;
        });
        return { status: "expired" };
      }
      const answer = confirmationSchema.parse(answered);
      // The membership is read when the answer arrives, however long it took.
      const status: string = await named("confirm", async () => {
        const member = await memberNow(env, orgId, userId);
        return inReportDatabase(env, orgId, async (query) => {
          if (!member) await endReport(query, orgId, reportId, "cancelled", STARTER_GONE_WAITING);
          else if (!answer.confirmed || answer.userId !== userId) {
            await endReport(query, orgId, reportId, "cancelled", DECLINED);
          } else await confirmReport(query, orgId, reportId);
          return (await findReport(query, orgId, { reportId }))?.status ?? "missing";
        });
      });
      if (status !== "running") return { status };
    }

    // Each page is its own step: a failure repeats that page only.
    const pages: PageTotals[] = [];
    let after = 0;
    for (let number = 1; ; number++) {
      const page: { totals: PageTotals; last: number | null } = await named(`read page ${number}`, () =>
        inReportDatabase(env, orgId, async (query) => {
          const lines = await orderPage(query, orgId, { year, toYear, after, upTo, size: PAGE_SIZE });
          const totals = totalsOf(lines);
          await setProgress(query, orgId, reportId, `Read ${(number - 1) * PAGE_SIZE + totals.orders} orders`);
          return { totals, last: totals.orders === PAGE_SIZE ? lines.at(-1)!.order_id : null };
        }),
      );
      pages.push(page.totals);
      if (page.last === null) break;
      if (number === MAX_PAGES) {
        await named("stop: too large", async () => {
          await write((query) => endReport(query, orgId, reportId, "failed", TOO_LARGE));
          return true;
        });
        return { status: "failed" };
      }
      after = page.last;
    }

    // One row, found by the run's id: saving it twice leaves the same row.
    const saved = await named("save report", async () => {
      const member = await memberNow(env, orgId, userId);
      await write((query) =>
        member
          ? saveSummary(query, orgId, reportId, summarise(year, pages, toYear))
          : endReport(query, orgId, reportId, "refused", STARTER_GONE),
      );
      return Boolean(member);
    });
    if (!saved) return { status: "refused" };

    // The run sleeps here, using no CPU, until approve_report sends the event.
    current = "wait for approval";
    let sent: unknown;
    try {
      const event = await step.waitForEvent<Approval>("wait for approval", {
        type: APPROVAL,
        timeout: APPROVAL_TIMEOUT,
      });
      sent = event.payload;
    } catch (error) {
      console.log(`${log} no approval: ${(error as Error).name}`);
      await named("mark expired", async () => {
        await write((query) => endReport(query, orgId, reportId, "expired", NOT_APPROVED));
        return true;
      });
      return { status: "expired" };
    }
    const approval = approvalSchema.parse(sent);

    // Both people are checked again right before publishing. The update only
    // matches a report still waiting, so a repeat publishes nothing twice.
    return await named("publish", async () => {
      const approver = await memberNow(env, orgId, approval.approverId);
      const refusal =
        approver?.role !== "admin" ? APPROVER_NOT_ADMIN : (await memberNow(env, orgId, userId)) ? null : STARTER_GONE;
      return inReportDatabase(env, orgId, async (query) => {
        if (refusal) await endReport(query, orgId, reportId, "refused", refusal);
        else await publish(query, orgId, reportId, approval.approverId);
        return { status: (await findReport(query, orgId, { reportId }))?.status ?? "missing" };
      });
    });
  } catch (error) {
    // A step ran out of retries. Say where, so the user knows what to do.
    const failedAt = current;
    console.error(`${log} failed at "${failedAt}"`);
    await step.do("record failure", STEP, () =>
      quietly(async () => {
        const reason = `Failed at the step "${failedAt}", even after retries. Nothing was published. Start a new report.`;
        await write((query) => endReport(query, orgId, reportId, "failed", reason));
        return true;
      }),
    );
    throw error;
  }
}

export class GenerateSalesReport extends WorkflowEntrypoint<Env, ReportParams> {
  override async run(event: WorkflowEvent<ReportParams>, step: WorkflowStep) {
    const params = reportParams.safeParse(event.payload);
    // It would be just as wrong next time.
    if (!params.success) throw new NonRetryableError("These aren't a report's parameters");
    return runReport(this.env, params.data, step);
  }
}
