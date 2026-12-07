// A report as the tools, the tasks and the screen all show it: the same words
// and the same data, whichever way the user's app asks.
import { z } from "zod";
import type { Tenant } from "../tenant";
import { STATUSES, type Report } from "./store";
import { summarySchema } from "./summary";

export const reportViewSchema = z.object({
  run_id: z.string(),
  year: z.number(),
  to_year: z.number().nullable(),
  status: z.enum(STATUSES),
  current_step: z.string(),
  reason: z.string().nullable(),
  started_by_you: z.boolean(),
  summary: summarySchema.nullable(),
});

export function viewOf(report: Report, userId: string): z.infer<typeof reportViewSchema> {
  const ready = report.status === "awaiting_approval" || report.status === "published";
  return {
    run_id: report.report_id,
    year: report.year,
    to_year: report.to_year,
    status: report.status,
    current_step: report.progress,
    reason: report.reason,
    started_by_you: report.created_by === userId,
    summary: ready ? report.summary : null,
  };
}

export const yearsOf = ({ year, to_year }: Pick<Report, "year" | "to_year">) =>
  to_year ? `${year} to ${to_year}` : String(year);

export function describe(report: Report, role: Tenant["role"]): string {
  const { status, progress, reason, summary } = report;
  const lines = [`Report ${report.report_id} for ${yearsOf(report)}: ${status}. ${progress}.`];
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
