// The KPI card: one number, how it changed from the period before, and how far it
// is to a target. A row of them heads the dashboard, the forecast and a report.
import { format, headline, type Format } from "../shared";
import { Sparkline } from "./time";

export interface Kpi {
  label: string;
  value: number;
  format: Format;
  /** The same number for the period before, to show the change. */
  previous?: number | null;
  /** What the company aims for in this period. null or missing: none is set. */
  target?: number | null;
  /** A low to high range, for an estimate. */
  range?: [number, number];
  /** Earlier values, oldest first, drawn as a small trend line. */
  trend?: number[];
}

function Change({ value, previous }: { value: number; previous: number }) {
  if (previous === 0) return <p className="hint">No sales the period before</p>;
  const percent = Math.round(((value - previous) / previous) * 100);
  const way = percent > 0 ? "up" : percent < 0 ? "down" : "flat";
  return (
    <p className={`change ${way}`}>
      <span aria-hidden="true">{way === "up" ? "▲" : way === "down" ? "▼" : "■"}</span>
      {way === "flat" ? " No change" : ` ${way === "up" ? "Up" : "Down"} ${Math.abs(percent)}%`}
      <span className="hint"> on the period before</span>
    </p>
  );
}

function Target({ value, target, as }: { value: number; target: number; as: Format }) {
  const share = Math.round((value / target) * 100);
  return (
    <div className="target">
      <svg className="bar" aria-hidden="true">
        <rect className="track" width="100%" height="100%" rx="3" />
        <rect width={`${Math.min(share, 100)}%`} height="100%" rx="3" />
      </svg>
      <p className="hint">
        {share}% of the {headline(target, as)} target
      </p>
    </div>
  );
}

export function KpiCard({ label, value, format: as, previous, target, range, trend }: Kpi) {
  return (
    <div className="kpi">
      <dt>{label}</dt>
      <dd>
        <span className="figure">{headline(value, as)}</span>
        {trend && <Sparkline values={trend} />}
        {range && (
          <p className="hint">
            Likely {headline(range[0], as)} to {headline(range[1], as)}
          </p>
        )}
        {previous != null && <Change value={value} previous={previous} />}
        {target ? <Target value={value} target={target} as={as} /> : null}
      </dd>
    </div>
  );
}

export function KpiRow({ items }: { items: Kpi[] }) {
  return (
    <dl className="kpis">
      {items.map((item) => (
        <KpiCard key={item.label} {...item} />
      ))}
    </dl>
  );
}
