// Sales reports. In an app with MCP Tasks, generate_sales_report answers with a
// task. In any other app, start_sales_report and get_report_status do the same
// job. approve_report publishes, in both.
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { describe, reportViewSchema, viewOf, yearsOf } from "../reports/describe";
import { APPROVAL, MAX_YEARS, yearSchema, type ReportParams } from "../reports/params";
import { RunNotStarted, type ReportService } from "../reports/service";
import type { Report } from "../reports/store";
import { appSupports, taskOf } from "../tasks/protocol";
import type { Tenant } from "../tenant";
import { WIDGETS } from "../widgets/uris";
import { databaseError, forbidden, toolError } from "./results";
import { confirmationFields } from "../security/confirm";

const NOT_FOUND = "There is no report with that id that you can see.";
const screen = { ui: { resourceUri: WIDGETS.reportStatus } };
const startedSchema = z.object({ run_id: z.string(), year: z.number(), to_year: z.number().nullable() });

export function registerReportTools(
  server: McpServer,
  reports: ReportService,
  tenant: Tenant,
  workflow: Workflow<ReportParams>,
): void {
  const { userId, role } = tenant;

  const startFailed = (error: unknown) =>
    error instanceof RunNotStarted
      ? toolError("Could not start the report just now. Try again shortly.")
      : databaseError("start the report", error, tenant);

  registerAppTool(
    server,
    "generate_sales_report",
    {
      title: "Generate a sales report",
      description: `Build the company's sales report for one calendar year, or for several (at most ${MAX_YEARS}): totals by month and the top products and customers. It works in the background and shows its own progress on screen. In an app with MCP Tasks it is tracked as a task, and a report over more than one year first asks the user to confirm. A company admin must approve it before it is published. Calling it again for the same years while that report is still open returns the open one instead of starting another.`,
      inputSchema: z
        .strictObject({
          from_year: yearSchema.describe("The first calendar year, such as 2025."),
          to_year: yearSchema.optional().describe("The last year, only for a report over several years."),
          // A report that uses a large share of the plan asks first (step 20).
          ...confirmationFields,
        })
        .refine(({ from_year, to_year = from_year }) => to_year >= from_year && to_year - from_year < MAX_YEARS, {
          message: `to_year must be from_year or later, covering at most ${MAX_YEARS} years`,
        }),
      outputSchema: startedSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      _meta: screen,
    },
    async ({ from_year, to_year }, ctx) => {
      const app = appSupports(ctx);
      const toYear = to_year === from_year ? undefined : to_year;
      // The model must not be able to confirm for the user.
      if (toYear && !(app.tasks && app.forms)) {
        return toolError(
          "Nothing was started. A report over more than one year needs the user's own confirmation, which this app can't ask for. Offer one report per year with start_sales_report instead.",
        );
      }
      let report: Report | null;
      let existing = false;
      try {
        const started = await reports.start(from_year, toYear);
        existing = started.existing;
        report = await reports.look(started.reportId);
      } catch (error) {
        return startFailed(error);
      }
      if (!report) return toolError("The report was started but can't be read yet. Check get_report_status.");
      const structuredContent = { run_id: report.report_id, year: report.year, to_year: report.to_year };
      const text = `Report ${report.report_id} for ${yearsOf(report)} ${existing ? "is already open, so no second one was started." : "started."}${app.tasks ? "" : " Use get_report_status to follow it."}`;
      const result = { content: [{ type: "text" as const, text }], structuredContent };
      if (!app.tasks) return result;
      // A task: the app follows it with tasks/get. It is already saved, so any
      // copy of the Worker can answer.
      return { ...result, ...taskOf(report), resultType: "task" } as CallToolResult & typeof result;
    },
  );

  registerAppTool(
    server,
    "start_sales_report",
    {
      title: "Start a year-end sales report",
      description:
        "Start building the company's sales report for one calendar year, in an app without MCP Tasks. It answers at once with a run id and works in the background; follow it with get_report_status. A company admin must approve it before it is published. Calling it again for the same year while that report is still open returns the open one instead of starting another.",
      inputSchema: z.strictObject({
        year: yearSchema.describe("The calendar year to report on, such as 2025."),
        ...confirmationFields,
      }),
      outputSchema: startedSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      _meta: screen,
    },
    async ({ year }) => {
      let reportId: string;
      let existing: boolean;
      try {
        ({ reportId, existing } = await reports.start(year));
      } catch (error) {
        return startFailed(error);
      }
      return {
        content: [
          {
            type: "text" as const,
            text: `Report ${reportId} for ${year} ${existing ? "is already open, so no second one was started" : "started"}. Use get_report_status to follow it.`,
          },
        ],
        structuredContent: { run_id: reportId, year, to_year: null },
      };
    },
  );

  server.registerTool(
    "get_report_status",
    {
      title: "Check a sales report",
      description:
        "Show a sales report run: its status, the current step, why it ended if it wasn't published, and a short summary once the numbers are ready. Admins can see every report of their company, other users only their own. Without run_id, shows the latest one. Reports are kept in Stockroom, so when the user asks about \"that report\" or \"my report\", even in a new chat, call it without run_id instead of asking which report.",
      inputSchema: z.strictObject({ run_id: z.uuid().max(36).optional().describe("The report's run id.") }),
      outputSchema: z.object({ report: reportViewSchema.nullable() }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ run_id }) => {
      let found: Report | null;
      try {
        found = await reports.look(run_id);
      } catch (error) {
        return databaseError("read the report", error, tenant);
      }
      if (!found) {
        const text = run_id ? NOT_FOUND : "There is no report yet.";
        return { content: [{ type: "text" as const, text }], structuredContent: { report: null } };
      }
      return {
        content: [{ type: "text" as const, text: describe(found, role) }],
        structuredContent: { report: viewOf(found, userId) },
      };
    },
  );

  server.registerTool(
    "approve_report",
    {
      title: "Approve and publish a sales report",
      description:
        "Approve a sales report that is awaiting approval, so its run publishes it. Admins only. Call it only when the user has asked to approve this report, never on your own after starting or checking one. Publishing happens a moment later; confirm it with get_report_status.",
      inputSchema: z.strictObject({ run_id: z.uuid().max(36).describe("The report's run id.") }),
      outputSchema: z.object({ run_id: z.string(), approval_sent: z.boolean() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ run_id }) => {
      if (role !== "admin") return forbidden("approve reports");
      let found: Report | null;
      try {
        found = await reports.look(run_id);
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
