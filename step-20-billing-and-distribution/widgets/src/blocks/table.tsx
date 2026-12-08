// The table: columns that can sort, the first column kept in view while a wide
// table scrolls sideways, and rows that can be marked (for example, large orders).
import { useState, type ReactNode } from "react";

export interface Column<Row> {
  key: string;
  label: string;
  /** Right-aligned, for numbers. */
  end?: boolean;
  /** The value the column sorts by. Without one, the column doesn't sort. */
  sortBy?: (row: Row) => string | number;
  /** Names read A to Z first. Numbers and dates start with the largest and newest. */
  ascendingFirst?: boolean;
  className?: string;
  show: (row: Row) => ReactNode;
}

interface Sort {
  key: string;
  up: boolean;
}

function Heading<Row>({ column, sort, onSort }: { column: Column<Row>; sort: Sort | null; onSort: (sort: Sort) => void }) {
  const mine = sort?.key === column.key ? sort : null;
  if (!column.sortBy) {
    return <th scope="col" className={column.end ? "end" : undefined}>{column.label}</th>;
  }
  return (
    <th scope="col" className={column.end ? "end" : undefined} aria-sort={mine ? (mine.up ? "ascending" : "descending") : "none"}>
      <button type="button" className="sort" onClick={() => onSort({ key: column.key, up: mine ? !mine.up : Boolean(column.ascendingFirst) })}>
        {column.label}
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={mine ? "on" : undefined}>
          <path d={mine ? (mine.up ? "M12 19V5m-6 6 6-6 6 6" : "M12 5v14m-6-6 6 6 6-6") : "m7 15 5 5 5-5M7 9l5-5 5 5"} />
        </svg>
      </button>
    </th>
  );
}

export function DataTable<Row>(props: {
  label: string;
  columns: Column<Row>[];
  rows: Row[];
  rowKey: (row: Row) => string;
  /** Marks a row, with a reason read out by screen readers. */
  mark?: (row: Row) => string | null;
  className?: string;
  footer?: ReactNode;
  onSorted?: (sorted: boolean) => void;
}) {
  const { label, columns, rows, rowKey, mark, className, footer, onSorted } = props;
  const [sort, setSort] = useState<Sort | null>(null);
  const by = columns.find((column) => column.key === sort?.key)?.sortBy;
  const shown =
    sort && by
      ? [...rows].sort((a, b) => {
          const [x, y] = [by(a), by(b)];
          const compared = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), "en", { numeric: true });
          return sort.up ? compared : -compared;
        })
      : rows; // As the server sent them.

  function sortBy(next: Sort) {
    setSort(next);
    onSorted?.(true);
  }

  return (
    /* Reachable by keyboard, so it can be scrolled without a mouse or finger. */
    <div className="scroll" tabIndex={0} role="region" aria-label={`${label}, scrolls sideways`}>
      <table className={`data ${className ?? ""}`}>
        <thead>
          <tr>
            {columns.map((column) => (
              <Heading key={column.key} column={column} sort={sort} onSort={sortBy} />
            ))}
          </tr>
        </thead>
        <tbody>
          {shown.map((row) => {
            const marked = mark?.(row) ?? null;
            return (
              <tr key={rowKey(row)} className={marked ? "marked" : undefined}>
                {columns.map((column, index) =>
                  index === 0 ? (
                    <th key={column.key} scope="row" className={column.className}>
                      {column.show(row)}
                      {marked && <span className="tag">{marked}</span>}
                    </th>
                  ) : (
                    <td key={column.key} className={column.end ? "end" : column.className}>
                      {column.show(row)}
                    </td>
                  ),
                )}
              </tr>
            );
          })}
        </tbody>
        {footer && <tfoot>{footer}</tfoot>}
      </table>
    </div>
  );
}
