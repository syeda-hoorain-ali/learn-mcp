// What can be done with a report, for one signed-in user. The tools and the
// tasks both go through here, so they can't disagree about who may do what.
import { span } from "../observability";
import type { Tenant } from "../tenant";
import { tenantEnvelope, tenantKey } from "../tenancy/names";
import type { SalesDatabase } from "../tools/sales";
import { CONFIRMATION, type Confirmation, type ReportParams } from "./params";
import { countOrders, createReport, endReport, findReport, openReportFor, type Report } from "./store";
import { DECLINED, STARTER_GONE_WAITING } from "./workflow";

// States of a run that will never move again.
const DEAD = new Set(["errored", "terminated"]);
const STOPPED = "The run stopped before finishing. Nothing was published. Start a new report.";
export const CANCELLED = "Cancelled at the user's request. Nothing was published.";
const OPEN = new Set(["awaiting_confirmation", "running", "awaiting_approval"]);
const BUILDING = new Set(["awaiting_confirmation", "running"]);
const NO_RUN = "Its run never started. Start a new report.";
// start() saves the report just before it creates the run, so a run that is
// missing a moment after the report was saved is not yet a lost one.
const GRACE_MS = 60_000;

/** The run couldn't be created. The report is already marked failed. */
export class RunNotStarted extends Error {}

export interface ReportService {
  /** A report this user may see: any of the company's for an admin, otherwise their own. */
  look(reportId?: string): Promise<Report | null>;
  /**
   * Starts a report, or returns this user's open one for the same years, so a
   * repeated call can't make a duplicate.
   */
  start(year: number, toYear?: number): Promise<{ reportId: string; existing: boolean }>;
  /** Stops a report that is still open. One that has ended stays as it is. */
  cancel(report: Report, reason?: string): Promise<void>;
  /** Passes the starter's answer to the waiting run. */
  answer(report: Report, confirmed: boolean): Promise<void>;
}

export function reportService(
  db: SalesDatabase,
  tenant: Tenant,
  workflow: Workflow<ReportParams>,
  /** Whether a user is a member of this company right now. */
  isMember: (userId: string) => Promise<boolean>,
): ReportService {
  const { orgId, userId, role } = tenant;
  const ownedBy = role === "admin" ? undefined : userId;
  const find = (reportId?: string) => db((query) => findReport(query, orgId, { reportId, ownedBy }));
  const logFailure = (what: string, error: unknown) =>
    console.error(`${tenantKey(tenant, "error")} Could not ${what}: ${(error as Error).name}`);

  async function cancel(report: Report, reason = CANCELLED): Promise<void> {
    // The report is closed first: from here on nothing can publish it.
    const closed = await db((query) => endReport(query, orgId, report.report_id, "cancelled", reason));
    if (!closed) return;
    try {
      await (await workflow.get(report.report_id)).terminate();
    } catch (error) {
      // It may have just ended by itself. Either way it can't write any more.
      logFailure("terminate a run", error);
    }
  }

  async function look(reportId?: string): Promise<Report | null> {
    const found = await find(reportId);
    if (!found || !OPEN.has(found.status)) return found;
    // Nobody else can confirm it, so it is closed as soon as anyone looks.
    if (found.status === "awaiting_confirmation" && !(await isMember(found.created_by))) {
      await cancel(found, STARTER_GONE_WAITING);
      return find(found.report_id);
    }
    // The saved report, corrected if its run has died without saying so.
    try {
      // Only reached for an id this company's rows hold.
      const { status } = await (await workflow.get(found.report_id)).status();
      if (!DEAD.has(status)) return found;
    } catch (error) {
      // A run that doesn't exist will never move: the Worker stopped between
      // saving the report and creating the run. Any other error may pass.
      const lost = String((error as Error).message).includes("not_found");
      if (!lost || Date.now() - Date.parse(found.created_at) < GRACE_MS) {
        logFailure("read a run", error);
        return found;
      }
      await db((query) => endReport(query, orgId, found.report_id, "failed", NO_RUN));
      return find(found.report_id);
    }
    await db((query) => endReport(query, orgId, found.report_id, "failed", STOPPED));
    return find(found.report_id);
  }

  return {
    cancel,
    look,

    async start(year, toYear) {
      // A report for the same years that is still being built is returned, after checking that its
      // run is alive: one that died is closed, and a new one is started.
      const open = (to: number | null) => db((query) => openReportFor(query, orgId, userId, year, to));
      const earlier = await open(toYear ?? null);
      if (earlier && BUILDING.has((await look(earlier))?.status ?? "")) {
        return { reportId: earlier, existing: true };
      }
      const reportId = crypto.randomUUID();
      // Recorded first, so the run always finds its report. The lock inside
      // openReportFor is held until this transaction ends.
      const raced = await db(async (query) => {
        const again = await openReportFor(query, orgId, userId, year, toYear ?? null);
        if (again && again !== earlier) return again;
        const question = toYear
          ? `This report covers ${toYear - year + 1} years (${year} to ${toYear}), ${await countOrders(query, orgId, year, toYear)} orders. It starts once the user who asked for it confirms`
          : undefined;
        await createReport(query, orgId, userId, reportId, year, { toYear, question });
        return null;
      });
      if (raced) return { reportId: raced, existing: true };
      try {
        await span("workflow.create", { workflow: "sales-report" }, () =>
          workflow.create({ id: reportId, params: { ...tenantEnvelope(tenant), reportId, year, toYear } }),
        );
      } catch (error) {
        logFailure("start a report run", error);
        await db((query) => endReport(query, orgId, reportId, "failed", "Its run couldn't be started.")).catch(() => {});
        throw new RunNotStarted();
      }
      return { reportId, existing: false };
    },

    async answer(report, confirmed) {
      // A "no" needs no run to carry it out.
      if (!confirmed) return cancel(report, DECLINED);
      const run = await workflow.get(report.report_id);
      // Who answered comes from the verified sign-in. The run checks them again.
      const payload: Confirmation = { userId, confirmed };
      await run.sendEvent({ type: CONFIRMATION, payload });
    },
  };
}
