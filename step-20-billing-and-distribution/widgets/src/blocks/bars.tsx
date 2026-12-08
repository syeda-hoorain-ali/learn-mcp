// The chart: one horizontal bar per row, so long names stay readable on a phone.
// Rows marked as estimates are drawn hollow, with their likely range.
import { format, type Format } from "../shared";

export interface Bar {
  label: string;
  value: number;
  /** An estimate, not a recorded number. */
  estimate?: boolean;
  low?: number;
  high?: number;
}

export function BarChart(props: { title?: string; rows: Bar[]; format: Format; heading: string; measure: string; busy?: boolean }) {
  const { title, rows, format: as, heading, measure, busy } = props;
  const most = Math.max(1, ...rows.map((row) => row.high ?? row.value));
  const percent = (value: number) => (Math.max(0, value) / most) * 100;
  const share = (value: number) => `${percent(value)}%`;
  const table = (
    <div className="scroll" aria-busy={busy}>
      <table className="chart">
        <thead>
          <tr>
            <th scope="col">{heading}</th>
            <th scope="col" aria-label="Bar" />
            <th scope="col" className="end">{measure}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.label} className={row.estimate ? "estimate" : undefined}>
              <th scope="row">
                {row.label}
                {row.estimate && <span className="tag">estimate</span>}
              </th>
              <td className="bar-cell">
                <svg className="bar" aria-hidden="true">
                  {row.low !== undefined && row.high !== undefined && (
                    <rect className="range" x={share(row.low)} width={`${percent(row.high) - percent(row.low)}%`} height="100%" rx="3" />
                  )}
                  <rect width={share(row.value)} height="100%" rx="3" />
                </svg>
              </td>
              <td className="end">{format(row.value, as)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
  if (!title) return table;
  return (
    <section className="stack">
      <h2>{title}</h2>
      {table}
    </section>
  );
}
