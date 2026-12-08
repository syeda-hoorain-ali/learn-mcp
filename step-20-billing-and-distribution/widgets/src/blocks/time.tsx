// Charts over time, read left to right: a line for a trend, columns for each
// period's amount. Estimates (a forecast) are drawn dashed or hollow, with their
// likely range shaded. Hovering or focusing a point shows its value, and a hidden
// table gives screen readers the same numbers.
import { useLayoutEffect, useRef, useState } from "react";
import { format, type Format } from "../shared";

export interface Point {
  label: string;
  value: number;
  estimate?: boolean;
  low?: number;
  high?: number;
}

const HEIGHT = 190;
const PAD = { top: 14, right: 12, bottom: 24, left: 52 };

/** The width the chart has, kept up to date when the chat resizes it. */
function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry!.contentRect.width)));
    observer.observe(box);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

/** A round number at or above the largest value, so the axis reads cleanly. */
function niceMax(value: number) {
  if (value <= 0) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  const step = [1, 2, 2.5, 5, 10].find((m) => m * power >= value)!;
  return step * power;
}

const short = (value: number) => value.toLocaleString("en-US", { notation: "compact", maximumFractionDigits: 1 });

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2026-07" reads as "Jul 26"; other labels stay as they are. */
const axisLabel = (label: string) => {
  const month = /^(\d{4})-(\d{2})$/.exec(label);
  return month ? `${MONTHS[Number(month[2]) - 1]} ${month[1]!.slice(2)}` : label;
};

export function TimeChart(props: {
  title?: string;
  points: Point[];
  format: Format;
  measure: string;
  /** Default: a line for 6 or more points, columns for fewer. */
  variant?: "line" | "columns";
}) {
  const { title, points, format: as, measure } = props;
  const variant = props.variant ?? (points.length >= 6 ? "line" : "columns");
  const [ref, width] = useWidth();
  const [active, setActive] = useState<number | null>(null);

  const plotWidth = Math.max(0, width - PAD.left - PAD.right);
  const plotHeight = HEIGHT - PAD.top - PAD.bottom;
  const top = niceMax(Math.max(...points.map((p) => p.high ?? p.value)));
  const y = (value: number) => PAD.top + plotHeight - (Math.max(0, value) / top) * plotHeight;
  const step = points.length ? plotWidth / points.length : 0;
  const x = (index: number) => PAD.left + step * index + step / 2;
  // Leave out x labels that would run into each other (about 44px each).
  const every = Math.max(1, Math.ceil(44 / Math.max(step, 1)));
  const shown = active === null ? null : points[active]!;

  const actual = points.map((p, i) => ({ p, i })).filter(({ p }) => !p.estimate);
  const lastActual = actual[actual.length - 1];
  const estimated = points.map((p, i) => ({ p, i })).filter(({ p }) => p.estimate);
  const path = (list: { p: Point; i: number }[]) => list.map(({ p, i }, n) => `${n ? "L" : "M"}${x(i)},${y(p.value)}`).join("");
  const band = estimated.filter(({ p }) => p.low !== undefined && p.high !== undefined);
  const bandPath = band.length
    ? `M${band.map(({ p, i }) => `${x(i)},${y(p.high!)}`).join("L")}L${[...band].reverse().map(({ p, i }) => `${x(i)},${y(p.low!)}`).join("L")}Z`
    : "";

  const chart = (
    <div className="time-chart" ref={ref}>
      {width > 0 && (
        <svg width={width} height={HEIGHT} role="img" aria-label={`${title ?? measure}: ${points.map((p) => `${p.label} ${format(p.value, as)}${p.estimate ? " (estimate)" : ""}`).join(", ")}`}>
          {/* A recessive grid: the baseline, half way and the top. */}
          {[0, top / 2, top].map((tick) => (
            <g key={tick} className="grid">
              <line x1={PAD.left} x2={width - PAD.right} y1={y(tick)} y2={y(tick)} />
              <text x={PAD.left - 8} y={y(tick)} dy="0.32em" textAnchor="end">{short(tick)}</text>
            </g>
          ))}
          {points.map((p, i) =>
            i % every === 0 || i === points.length - 1 ? (
              <text key={p.label} className="axis" x={x(i)} y={HEIGHT - 6} textAnchor="middle">{axisLabel(p.label)}</text>
            ) : null,
          )}

          {variant === "columns" &&
            points.map((p, i) => {
              // A 2px gap between columns, and a 4px rounded top on the baseline.
              const w = Math.max(2, Math.min(step - 2, 48));
              const left = x(i) - w / 2;
              const h = Math.max(0, y(0) - y(p.value));
              const r = Math.min(4, w / 2, h);
              const d = `M${left},${y(0)}V${y(p.value) + r}Q${left},${y(p.value)} ${left + r},${y(p.value)}H${left + w - r}Q${left + w},${y(p.value)} ${left + w},${y(p.value) + r}V${y(0)}Z`;
              return (
                <g key={p.label} className={p.estimate ? "estimate" : undefined}>
                  {p.low !== undefined && p.high !== undefined && (
                    <line className="whisker" x1={x(i)} x2={x(i)} y1={y(p.low)} y2={y(p.high)} />
                  )}
                  <path className={`column${active === i ? " on" : ""}`} d={d} />
                </g>
              );
            })}

          {variant === "line" && (
            <>
              {bandPath && <path className="band" d={bandPath} />}
              <path className="line" d={path(actual)} />
              {estimated.length > 0 && (
                <path className="line estimate" d={path([...(lastActual ? [lastActual] : []), ...estimated])} />
              )}
              {active !== null && <line className="crosshair" x1={x(active)} x2={x(active)} y1={PAD.top} y2={y(0)} />}
              {points.map((p, i) => (
                <circle key={p.label} className={`marker${p.estimate ? " estimate" : ""}${active === i ? " on" : ""}`} cx={x(i)} cy={y(p.value)} r={active === i ? 5 : 4} />
              ))}
            </>
          )}

          {/* Hit areas wider than the marks: the whole column of the chart. */}
          {points.map((p, i) => (
            <rect
              key={p.label}
              className="hit"
              x={PAD.left + step * i}
              y={PAD.top}
              width={step}
              height={plotHeight}
              onPointerEnter={() => setActive(i)}
              onPointerLeave={() => setActive(null)}
            />
          ))}
        </svg>
      )}
      <p className="readout" aria-hidden="true">
        {shown ? (
          <>
            <strong>{axisLabel(shown.label)}</strong> {format(shown.value, as)}
            {shown.estimate && shown.low !== undefined && shown.high !== undefined
              ? ` estimate, likely ${format(shown.low, as)} to ${format(shown.high, as)}`
              : shown.estimate
                ? " estimate"
                : ""}
          </>
        ) : (
          <span className="hint">Point at a {variant === "line" ? "month" : "column"} for its value.</span>
        )}
      </p>
      <table className="visually-hidden">
        <caption>{title ?? measure}</caption>
        <thead>
          <tr><th scope="col">Period</th><th scope="col">{measure}</th></tr>
        </thead>
        <tbody>
          {points.map((p) => (
            <tr key={p.label}>
              <th scope="row">{p.label}</th>
              <td>{format(p.value, as)}{p.estimate ? " (estimate)" : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  if (!title) return chart;
  return (
    <section className="stack">
      <h2>{title}</h2>
      {chart}
    </section>
  );
}

/** A tiny trend line for a KPI card: no axis, just the shape. */
export function Sparkline({ values }: { values: number[] }) {
  if (values.length < 2) return null;
  const most = Math.max(...values, 1);
  const least = Math.min(...values, 0);
  const span = most - least || 1;
  const d = values
    .map((v, i) => `${i ? "L" : "M"}${(i / (values.length - 1)) * 100},${28 - ((v - least) / span) * 26 - 1}`)
    .join("");
  return (
    <svg className="sparkline" viewBox="0 0 100 28" preserveAspectRatio="none" aria-hidden="true">
      <path d={d} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
