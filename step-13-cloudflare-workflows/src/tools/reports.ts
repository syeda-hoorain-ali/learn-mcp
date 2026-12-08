// Year-end sales reports: one tool starts the Workflow and answers at once, one
// reports how far it has got, and one sends the approval it waits for.
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { APPROVAL, yearSchema, type ReportParams } from "../reports/params";
import { STATUSES, createReport, endReport, findReport, openReportFor, type Report } from "../reports/store";
import { summarySchema } from "../reports/summary";
import type { Tenant } from "../tenant";
import { tenantEnvelope, tenantKey } from "../tenancy/names";
import { databaseError, forbidden, toolError } from "./results";
import type { SalesDatabase } from "./sales";

const reportSchema = z.object({
  report: z
    .object({
      run_id: z.string(),
      year: z.number(),
      status: z.enum(STATUSES),
      current_step: z.string(),
      reason: z.string().nullable(),
      started_by_you: z.boolean(),
      summary: summarySchema.nullable(),
    })
    .nullable(),
});

const NOT_FOUND = "There is no report with that id that you can see.";
// States of a run that will never move again.
const DEAD = new Set(["errored", "terminated"]);
const STOPPED = "The run stopped before finishing. Nothing was published. Start a new report.";
const NO_RUN = "Its run never started. Start a new report.";
// The tool saves the report just before it creates the run, so a run that is
// missing a moment after the report was saved is not yet a lost one.
const GRACE_MS = 60_000;

function describe(report: Report, role: Tenant["role"]): string {
  const { status, year, progress, reason, summary } = report;
  const lines = [`Report ${report.report_id} for ${year}: ${status}. ${progress}.`];
  if (reason) lines.push(reason);
  if (summary && (status === "awaiting_approval" || status === "published")) {
    lines.push(
      `${summary.orders} orders, ${summary.units} units, revenue ${summary.revenue.toFixed(2)}.`,
      ...(summary.top_products[0] ? [`Top product: ${summary.top_products[0].product}.`] : []),
      ...(summary.top_customers[0] ? [`Top customer: ${summary.top_customers[0].customer}.`] : []),
    );
  }
  if (status === "running") lines.push("It is still working. Check again in a little while, not straight away.");
  if (status === "awaiting_approval") {
    lines.push(
      role === "admin"
        ? "It is not published yet. Approve it with approve_report only if the user asks you to."
        : "It is not published yet. A company admin has to approve it.",
    );
  }
  return lines.join("\n");
}

export function registerReportTools(
  server: McpServer,
  db: SalesDatabase,
  tenant: Tenant,
  workflow: Workflow<ReportParams>,
): void {
  const { orgId, userId, role } = tenant;
  // Admins see every report of their company, others only their own.
  const ownedBy = role === "admin" ? undefined : userId;

  /** The saved report, corrected if its run has died without saying so. */
  async function look(reportId?: string): Promise<Report | null> {
    const found = await db((query) => findReport(query, orgId, { reportId, ownedBy }));
    if (!found || (found.status !== "running" && found.status !== "awaiting_approval")) return found;
    try {
      // Only reached for an id this company's rows hold.
      const { status } = await (await workflow.get(found.report_id)).status();
      if (!DEAD.has(status)) return found;
    } catch (error) {
      // A run that doesn't exist will never move: the Worker stopped between
      // saving the report and creating the run. Any other error may pass.
      const lost = String((error as Error).message).includes("not_found");
      if (!lost || Date.now() - Date.parse(found.created_at) < GRACE_MS) {
        console.error(`${tenantKey(tenant, "error")} Could not read a run: ${(error as Error).name}`);
        return found;
      }
      await db((query) => endReport(query, orgId, found.report_id, "failed", NO_RUN));
      return db((query) => findReport(query, orgId, { reportId: found.report_id, ownedBy }));
    }
    await db((query) => endReport(query, orgId, found.report_id, "failed", STOPPED));
    return db((query) => findReport(query, orgId, { reportId: found.report_id, ownedBy }));
  }

  server.registerTool(
    "start_sales_report",
    {
      title: "Start a year-end sales report",
      description:
        "Start building the company's sales report for one calendar year: totals by month and the top products and customers. It answers at once with a run id and works in the background; follow it with get_report_status. A company admin must approve it before it is published. Calling it again for the same year while that report is still open returns the open one instead of starting another.",
      inputSchema: z.strictObject({ year: yearSchema.describe("The calendar year to report on, such as 2025.") }),
      outputSchema: z.object({ run_id: z.string(), year: z.number() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ year }) => {
      const reportId = crypto.randomUUID();
      const opened = (text: string, id: string) => ({
        content: [{ type: "text" as const, text: `Report ${id} for ${year} ${text}. Use get_report_status to follow it.` }],
        structuredContent: { run_id: id, year },
      });
      let raced: string | null;
      try {
        // A report for the same year that is still being built is returned, after checking that its
        // run is alive: one that died is closed, and a new one is started.
        const earlier = await db((query) => openReportFor(query, orgId, userId, year));
        if (earlier && (await look(earlier))?.status === "running") {
          return opened("is already open, so no second one was started", earlier);
        }
        // Recorded first, so the run always finds its report. The lock inside
        // openReportFor is held until this transaction ends.
        raced = await db(async (query) => {
          const again = await openReportFor(query, orgId, userId, year);
          if (again && again !== earlier) return again;
          await createReport(query, orgId, userId, reportId, year);
          return null;
        });
      } catch (error) {
        return databaseError("start the report", error, tenant);
      }
      if (raced) return opened("is already open, so no second one was started", raced);
      try {
        await workflow.create({ id: reportId, params: { ...tenantEnvelope(tenant), reportId, year } });
      } catch (error) {
        console.error("Could not start a report run:", (error as Error).name);
        await db((query) => endReport(query, orgId, reportId, "failed", "Its run couldn't be started.")).catch(() => {});
        return toolError("Could not start the report just now. Try again shortly.");
      }
      return opened("started", reportId);
    },
  );

  server.registerTool(
    "get_report_status",
    {
      title: "Check a sales report",
      description:
        "Show a sales report run: its status, the current step, why it ended if it wasn't published, and a short summary once the numbers are ready. Admins can see every report of their company, other users only their own. Without run_id, shows the latest one.",
      inputSchema: z.strictObject({ run_id: z.uuid().optional().describe("The id start_sales_report returned.") }),
      outputSchema: reportSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ run_id }) => {
      let found: Report | null;
      try {
        found = await look(run_id);
      } catch (error) {
        return databaseError("read the report", error, tenant);
      }
      if (!found) {
        const text = run_id ? NOT_FOUND : "There is no report yet.";
        return { content: [{ type: "text" as const, text }], structuredContent: { report: null } };
      }
      const ready = found.status === "awaiting_approval" || found.status === "published";
      return {
        content: [{ type: "text" as const, text: describe(found, role) }],
        structuredContent: {
          report: {
            run_id: found.report_id,
            year: found.year,
            status: found.status,
            current_step: found.progress,
            reason: found.reason,
            started_by_you: found.created_by === userId,
            summary: ready ? found.summary : null,
          },
        },
      };
    },
  );

  server.registerTool(
    "approve_report",
    {
      title: "Approve and publish a sales report",
      description:
        "Approve a sales report that is awaiting approval, so its run publishes it. Admins only. Call it only when the user has asked to approve this report, never on your own after starting or checking one. Publishing happens a moment later; confirm it with get_report_status.",
      inputSchema: z.strictObject({ run_id: z.uuid().describe("The report's run id.") }),
      outputSchema: z.object({ run_id: z.string(), approval_sent: z.boolean() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ run_id }) => {
      if (role !== "admin") return forbidden("approve reports");
      let found: Report | null;
      try {
        found = await look(run_id);
      } catch (error) {
        return databaseError("read the report", error, tenant);
      }
      if (!found) return toolError(NOT_FOUND);
      if (found.status !== "awaiting_approval") {
        return toolError(`Nothing was approved. ${describe(found, role)}`);
      }
      try {
        const run = await workflow.get(found.report_id);
        // Who approved comes from the verified sign-in. The run checks them again.
        await run.sendEvent({ type: APPROVAL, payload: { approverId: userId } });
      } catch (error) {
        console.error("Could not send an approval:", (error as Error).name);
        return toolError("Could not send the approval just now. Try again shortly.");
      }
      return {
        content: [
          {
            type: "text" as const,
            text: `Approval sent for report ${found.report_id}. Check get_report_status in a moment to see it published.`,
          },
        ],
        structuredContent: { run_id: found.report_id, approval_sent: true },
      };
    },
  );
}
