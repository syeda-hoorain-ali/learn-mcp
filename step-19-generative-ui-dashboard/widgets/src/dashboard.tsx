// The sales dashboard: headline numbers against the period before and the
// company's target, the months in the period, and who and what sold best.
// The period buttons ask show_sales_dashboard again.
import { useState } from "react";
import { BarChart } from "./blocks/bars";
import { KpiRow } from "./blocks/kpi";
import { TimeChart } from "./blocks/time";
import { callTool, canCallTools, dataOf, Header, mount, Note, type Screen } from "./shared";

interface Totals {
  revenue: number;
  orders: number;
  units: number;
  average_order: number;
}
interface Row {
  label: string;
  revenue: number;
  orders: number;
  units: number;
}
export interface Dashboard {
  period: { name: string; from: string; to: string };
  previous: { from: string; to: string };
  currency: string;
  totals: Totals;
  previous_totals: Totals;
  /** For the whole period, from the company's monthly targets. null: none set. */
  targets: { revenue: number | null; orders: number | null };
  /** Oldest first. */
  months: Row[];
  top_products: Row[];
  top_customers: Row[];
}
type Input = { period?: string; from?: string; to?: string };

const PERIODS = {
  this_month: "This month",
  last_month: "Last month",
  this_quarter: "This quarter",
  last_quarter: "Last quarter",
  this_year: "This year",
  last_year: "Last year",
} as const;

function DashboardScreen({ app, input, result }: Screen<Input>) {
  const [data, setData] = useState(() => dataOf<Dashboard>(result));
  const [period, setPeriod] = useState(input.period ?? null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  async function show(next: keyof typeof PERIODS) {
    setBusy(true);
    setProblem("");
    try {
      setData(await callTool<Dashboard>(app, "show_sales_dashboard", { period: next }));
      setPeriod(next);
    } catch (error) {
      setProblem((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const money = { currency: data.currency };
  const { totals, previous_totals: before, targets } = data;
  // A trend line in a card only adds something over half a year or more; for a
  // shorter period the month chart below already shows it.
  const trend = (key: "revenue" | "orders") => (data.months.length >= 6 ? data.months.map((m) => m[key]) : undefined);

  return (
    <div className="stack" aria-busy={busy}>
      <Header title={`Sales dashboard: ${data.period.name.toLowerCase()}`} lead={`${data.period.from} to ${data.period.to}, compared with ${data.previous.from} to ${data.previous.to}`} />
      {canCallTools(app) && (
        <div className="tabs" role="group" aria-label="Period">
          {(Object.keys(PERIODS) as (keyof typeof PERIODS)[]).map((key) => (
            <button key={key} className={key === period ? "" : "quiet"} aria-pressed={key === period} disabled={busy} onClick={() => show(key)}>
              {PERIODS[key]}
            </button>
          ))}
        </div>
      )}
      {problem && <Note error>{problem}</Note>}
      <KpiRow
        items={[
          { label: "Revenue", value: totals.revenue, format: money, previous: before.revenue, target: targets.revenue, trend: trend("revenue") },
          { label: "Orders", value: totals.orders, format: "number", previous: before.orders, target: targets.orders, trend: trend("orders") },
          { label: "Units", value: totals.units, format: "number", previous: before.units },
          { label: "Average order", value: totals.average_order, format: money, previous: before.average_order },
        ]}
      />
      {totals.orders === 0 ? (
        <Note>No sales in this period.</Note>
      ) : (
        <>
          {data.months.length > 1 && (
            <TimeChart title="Revenue by month" measure="Revenue" format={money} points={data.months.map((m) => ({ label: m.label, value: m.revenue }))} />
          )}
          <div className="pair">
            <BarChart title="Top products" heading="Product" measure="Revenue" format={money} rows={data.top_products.map((p) => ({ label: p.label, value: p.revenue }))} />
            <BarChart title="Top customers" heading="Customer" measure="Revenue" format={money} rows={data.top_customers.map((c) => ({ label: c.label, value: c.revenue }))} />
          </div>
        </>
      )}
      {targets.revenue === null && targets.orders === null && (
        <p className="hint">No monthly targets are set in the company playbook.</p>
      )}
    </div>
  );
}

mount<Input>("stockroom-dashboard", (screen) => <DashboardScreen {...screen} />);
