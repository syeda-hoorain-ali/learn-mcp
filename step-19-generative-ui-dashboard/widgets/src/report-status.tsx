// A report's progress, then the report. It asks get_report_status until the
// report ends, so it works with or without MCP Tasks.
import { useCallback, useEffect, useState } from "react";
import { BarChart } from "./blocks/bars";
import { KpiRow } from "./blocks/kpi";
import { TimeChart } from "./blocks/time";
import { Stages } from "./blocks/stages";
import { callTool, canCallTools, Header, mount, Note, type Screen } from "./shared";

type Status =
  | "awaiting_confirmation"
  | "running"
  | "awaiting_approval"
  | "published"
  | "refused"
  | "expired"
  | "failed"
  | "cancelled";

interface Report {
  run_id: string;
  year: number;
  to_year: number | null;
  status: Status;
  current_step: string;
  reason: string | null;
  summary: {
    orders: number;
    units: number;
    revenue: number;
    months: { month: string; orders: number; revenue: number }[];
    top_products: { product: string; units: number; revenue: number }[];
    top_customers: { customer: string; orders: number; revenue: number }[];
  } | null;
}

const LABELS: Record<Status, string> = {
  awaiting_confirmation: "Waiting for confirmation",
  running: "Building",
  awaiting_approval: "Waiting for approval",
  published: "Published",
  refused: "Refused",
  expired: "Expired",
  failed: "Failed",
  cancelled: "Cancelled",
};
const STAGES = ["Started", "Numbers read", "Approved and published"];
/** How many stages are done. */
const DONE: Partial<Record<Status, number>> = { awaiting_confirmation: 0, running: 1, awaiting_approval: 2, published: 3 };
const ENDED = new Set<Status>(["published", "refused", "expired", "failed", "cancelled"]);
// Waiting for a person can take days, so the screen stops asking by itself.
const MAX_CHECKS = 120;

function ReportStatus({ app, result }: Screen<unknown>) {
  const given = result.structuredContent as { run_id?: string; report?: Report };
  const runId = given.run_id ?? given.report?.run_id;
  const [report, setReport] = useState<Report | null>(given.report ?? null);
  const [checks, setChecks] = useState(0);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const live = canCallTools(app);
  const ended = report !== null && ENDED.has(report.status);

  const check = useCallback(async () => {
    setBusy(true);
    try {
      const found = await callTool<{ report: Report | null }>(app, "get_report_status", { run_id: runId });
      setReport(found.report);
      setProblem(found.report ? "" : "This report can't be found.");
    } catch (error) {
      setProblem((error as Error).message);
    } finally {
      setBusy(false);
      setChecks((count) => count + 1);
    }
  }, [app, runId]);

  useEffect(() => {
    if (!live || ended || checks >= MAX_CHECKS) return;
    // At once the first time, then slower while a person is being waited for.
    const delay = checks === 0 ? 0 : report?.status === "running" ? 3000 : 10_000;
    const timer = setTimeout(check, delay);
    return () => clearTimeout(timer);
  }, [live, ended, checks, check, report?.status]);

  if (!report) {
    return <Note error={Boolean(problem)}>{problem || (live ? "Reading the report…" : "The report has started.")}</Note>;
  }
  const years = report.to_year ? `${report.year} to ${report.to_year}` : String(report.year);
  const done = DONE[report.status];
  const { summary } = report;

  return (
    <div className="stack">
      <Header title={`Sales report ${years}`} lead={LABELS[report.status]} />
      {done !== undefined && <Stages stages={STAGES} done={done} />}
      <Note error={report.status === "failed" || report.status === "refused"}>
        {report.reason ?? `${report.current_step}.`}
      </Note>
      {summary && (
        <>
          <KpiRow
            items={[
              { label: "Revenue", value: summary.revenue, format: "money" },
              { label: "Units", value: summary.units, format: "number" },
              { label: "Orders", value: summary.orders, format: "number" },
            ]}
          />
          <TimeChart title="By month" variant="columns" measure="Revenue" format="money" points={summary.months.map((m) => ({ label: m.month, value: m.revenue }))} />
          <BarChart title="Top products" heading="Product" measure="Revenue" format="money" rows={summary.top_products.map((p) => ({ label: p.product, value: p.revenue }))} />
          <BarChart title="Top customers" heading="Customer" measure="Revenue" format="money" rows={summary.top_customers.map((c) => ({ label: c.customer, value: c.revenue }))} />
        </>
      )}
      {problem && <Note error>{problem}</Note>}
      {live && !ended && (
        <div className="actions">
          <button className="quiet" disabled={busy} onClick={check}>
            {busy ? "Checking…" : "Check now"}
          </button>
        </div>
      )}
    </div>
  );
}

mount("stockroom-report-status", (screen) => <ReportStatus {...screen} />);
