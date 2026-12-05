// What can be done with a report, for one signed-in user. The tools and the
// tasks both go through here, so they can't disagree about who may do what.
import type { Tenant } from "../tenant";
import { tenantEnvelope, tenantKey } from "../tenancy/names";
import type { SalesDatabase } from "../tools/sales";
import { CONFIRMATION, type Confirmation, type ReportParams } from "./params";
import { countOrders, createReport, endReport, findReport, type Report } from "./store";
import { DECLINED, STARTER_GONE_WAITING } from "./workflow";

// States of a run that will never move again.
const DEAD = new Set(["errored", "terminated"]);
const STOPPED = "The run stopped before finishing. Nothing was published. Start a new report.";
export const CANCELLED = "Cancelled at the user's request. Nothing was published.";
const OPEN = new Set(["awaiting_confirmation", "running", "awaiting_approval"]);

/** The run couldn't be created. The report is already marked failed. */
export class RunNotStarted extends Error {}

export interface ReportService {
  /** A report this user may see: any of the company's for an admin, otherwise their own. */
  look(reportId?: string): Promise<Report | null>;
  start(year: number, toYear?: number): Promise<string>;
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

  return {
    cancel,

    async look(reportId) {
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
        logFailure("read a run", error);
        return found;
      }
      await db((query) => endReport(query, orgId, found.report_id, "failed", STOPPED));
      return find(found.report_id);
    },

    async start(year, toYear) {
      const reportId = crypto.randomUUID();
      // Recorded first, so the run always finds its report.
      await db(async (query) => {
        const question = toYear
          ? `This report covers ${toYear - year + 1} years (${year} to ${toYear}), ${await countOrders(query, orgId, year, toYear)} orders. It starts once the user who asked for it confirms`
          : undefined;
        await createReport(query, orgId, userId, reportId, year, { toYear, question });
      });
      try {
        await workflow.create({ id: reportId, params: { ...tenantEnvelope(tenant), reportId, year, toYear } });
      } catch (error) {
        logFailure("start a report run", error);
        await db((query) => endReport(query, orgId, reportId, "failed", "Its run couldn't be started.")).catch(() => {});
        throw new RunNotStarted();
      }
      return reportId;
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
