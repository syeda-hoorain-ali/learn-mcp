// The sales chart: totals as KPI cards, then one bar per month, product or
// customer. Switching the grouping asks get_sales_summary again, with the same dates.
import { useState } from "react";
import { BarChart } from "./blocks/bars";
import { KpiRow } from "./blocks/kpi";
import { TimeChart } from "./blocks/time";
import { callTool, canCallTools, dataOf, Header, mount, Note, type Screen } from "./shared";

const GROUPS = { month: "Month", product: "Product", customer: "Customer" } as const;
const MEASURES = { revenue: "Revenue", units: "Units", orders: "Orders" } as const;
type Group = keyof typeof GROUPS;
type Measure = keyof typeof MEASURES;

type Totals = Record<Measure, number>;
interface Summary {
  group_by: Group;
  rows: (Totals & { label: string })[];
  groups: number;
  totals: Totals;
}
type Input = { from?: string; to?: string; limit?: number };

const formatOf = (measure: Measure) => (measure === "revenue" ? "money" : "number");

function Chart({ app, input, result }: Screen<Input>) {
  const [summary, setSummary] = useState(() => dataOf<Summary>(result));
  const [measure, setMeasure] = useState<Measure>("revenue");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  async function regroup(group_by: Group) {
    setBusy(true);
    setProblem("");
    try {
      setSummary(await callTool<Summary>(app, "get_sales_summary", { ...input, group_by }));
    } catch (error) {
      setProblem((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  // Months arrive newest first. A chart over time reads oldest first.
  const rows = summary.group_by === "month" ? [...summary.rows].reverse() : summary.rows;
  const dates = [input.from && `from ${input.from}`, input.to && `to ${input.to}`].filter(Boolean).join(" ");

  return (
    <div className="stack">
      <Header title={`Sales by ${GROUPS[summary.group_by].toLowerCase()}`} lead={dates || "All dates"} />
      <KpiRow
        items={(Object.keys(MEASURES) as Measure[]).map((key) => ({
          label: MEASURES[key],
          value: summary.totals[key],
          format: formatOf(key),
        }))}
      />
      <div className="actions">
        {canCallTools(app) && (
          <div className="tabs" role="group" aria-label="Group by">
            {(Object.keys(GROUPS) as Group[]).map((group) => (
              <button
                key={group}
                className={group === summary.group_by ? "" : "quiet"}
                aria-pressed={group === summary.group_by}
                disabled={busy}
                onClick={() => regroup(group)}
              >
                {GROUPS[group]}
              </button>
            ))}
          </div>
        )}
        <div className="tabs" role="group" aria-label="Measure">
          {(Object.keys(MEASURES) as Measure[]).map((key) => (
            <button key={key} className={key === measure ? "" : "quiet"} aria-pressed={key === measure} onClick={() => setMeasure(key)}>
              {MEASURES[key]}
            </button>
          ))}
        </div>
      </div>
      {problem && <Note error>{problem}</Note>}
      {rows.length === 0 ? (
        <Note>No sales in that range.</Note>
      ) : summary.group_by === "month" ? (
        <TimeChart
          variant="columns"
          points={rows.map((row) => ({ label: row.label, value: row[measure] }))}
          format={formatOf(measure)}
          measure={MEASURES[measure]}
        />
      ) : (
        <BarChart
          rows={rows.map((row) => ({ label: row.label, value: row[measure] }))}
          format={formatOf(measure)}
          heading={GROUPS[summary.group_by]}
          measure={MEASURES[measure]}
          busy={busy}
        />
      )}
      <p className="hint">
        Showing {rows.length} of {summary.groups}. The totals cover all of them.
      </p>
    </div>
  );
}

mount<Input>("stockroom-sales-chart", (screen) => <Chart {...screen} />);
