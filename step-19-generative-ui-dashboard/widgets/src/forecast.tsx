// The forecast: what the coming months may bring if the recent trend holds,
// with a likely range, after the months it was worked out from.
import { TimeChart } from "./blocks/time";
import { KpiRow } from "./blocks/kpi";
import { dataOf, Header, mount, type Screen } from "./shared";

interface Estimate {
  month: string;
  revenue: number;
  low: number;
  high: number;
  orders: number;
}
export interface Forecast {
  currency: string;
  /** How it was worked out, in plain words. */
  method: string;
  /** The finished months it was fitted on, oldest first. */
  history: { month: string; revenue: number; orders: number }[];
  /** This month, not finished: sales so far and the trend for the whole month. */
  this_month?: { month: string; revenue_so_far: number; orders_so_far: number; estimate: number };
  forecast: Estimate[];
  total: { revenue: number; low: number; high: number; orders: number };
}

function ForecastScreen({ result }: Screen<unknown>) {
  const data = dataOf<Forecast>(result);
  const money = { currency: data.currency };
  const months = data.forecast.length;
  const span = `${data.forecast[0]!.month} to ${data.forecast[months - 1]!.month}`;

  return (
    <div className="stack">
      <Header title={`Sales forecast, next ${months === 1 ? "month" : `${months} months`}`} lead={`${span}. An estimate, not a promise.`} />
      <KpiRow
        items={[
          { label: "Expected revenue", value: data.total.revenue, format: money, range: [data.total.low, data.total.high] },
          { label: "Expected orders", value: data.total.orders, format: "number" },
          ...(data.this_month
            ? [{ label: `${data.this_month.month} so far (not in the estimate)`, value: data.this_month.revenue_so_far, format: money }]
            : []),
        ]}
      />
      <TimeChart
        title="Revenue: the last 12 months, then the estimate"
        measure="Revenue"
        format={money}
        variant="line"
        points={[
          ...data.history.map((m) => ({ label: m.month, value: m.revenue })),
          ...data.forecast.map((m) => ({ label: m.month, value: m.revenue, low: m.low, high: m.high, estimate: true })),
        ]}
      />
      <p className="hint">Solid: recorded months. Dashed: the estimate, with its likely range shaded.</p>
      <p className="hint">{data.method}</p>
    </div>
  );
}

mount("stockroom-forecast", (screen) => <ForecastScreen {...screen} />);
