// The orders table. It shows the page list_orders returned, and "Load more"
// asks for the next page with the same filters.
import { useState } from "react";
import { callTool, canCallTools, dataOf, Header, money, mount, Note, type Screen } from "./shared";

interface Order {
  order_ref: string;
  order_date: string;
  customer: string;
  city: string;
  products: string;
  total: number;
}
interface Page {
  orders: Order[];
  next_cursor: string | null;
}
type Filters = Record<string, unknown>;

type Column = "order_ref" | "order_date" | "customer" | "total";
interface Sort {
  by: Column;
  up: boolean;
}

function sorted(orders: Order[], sort: Sort | null) {
  if (!sort) return orders; // As the server sent them: newest first.
  const { by, up } = sort;
  return [...orders].sort((a, b) => {
    const compared =
      by === "total" ? a.total - b.total : a[by].localeCompare(b[by], "en", { numeric: true });
    return up ? compared : -compared;
  });
}

/** A column heading that sorts: first press one way, the next press the other. */
function Heading(props: { by: Column; sort: Sort | null; onSort: (sort: Sort) => void; end?: boolean; children: string }) {
  const { by, sort, onSort, end, children } = props;
  const mine = sort?.by === by ? sort : null;
  // Names read A to Z first. Numbers and dates start with the largest and newest.
  const first = by === "customer";
  return (
    <th scope="col" className={end ? "end" : undefined} aria-sort={mine ? (mine.up ? "ascending" : "descending") : "none"}>
      <button type="button" className="sort" onClick={() => onSort({ by, up: mine ? !mine.up : first })}>
        {children}
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={mine ? "on" : undefined}>
          <path d={mine ? (mine.up ? "M12 19V5m-6 6 6-6 6 6" : "M12 5v14m-6-6 6 6 6-6") : "m7 15 5 5 5-5M7 9l5-5 5 5"} />
        </svg>
      </button>
    </th>
  );
}

function Orders({ app, input, result }: Screen<Filters>) {
  const first = dataOf<Page>(result);
  const [more, setMore] = useState<Order[]>([]);
  const [cursor, setCursor] = useState(first.next_cursor);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [sort, setSort] = useState<Sort | null>(null);
  const orders = sorted([...first.orders, ...more], sort);

  async function loadMore() {
    setBusy(true);
    setProblem("");
    try {
      const page = await callTool<Page>(app, "list_orders", { ...input, cursor });
      setMore((shown) => [...shown, ...page.orders]);
      setCursor(page.next_cursor);
    } catch (error) {
      setProblem((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const filters = [
    input.customer && `customer “${input.customer}”`,
    input.product && `product “${input.product}”`,
    input.from && `from ${input.from}`,
    input.to && `to ${input.to}`,
  ].filter(Boolean);

  return (
    <div className="stack">
      <Header title="Orders" lead={`Newest first${filters.length ? `, ${filters.join(", ")}` : ""}`} />
      {orders.length === 0 ? (
        <Note>No orders match those filters.</Note>
      ) : (
        /* Reachable by keyboard, so it can be scrolled without a mouse or finger. */
        <div className="scroll" tabIndex={0} role="region" aria-label="Orders, scrolls sideways">
          <table className="orders">
            <thead>
              <tr>
                <Heading by="order_ref" sort={sort} onSort={setSort}>Order</Heading>
                <Heading by="order_date" sort={sort} onSort={setSort}>Date</Heading>
                <Heading by="customer" sort={sort} onSort={setSort}>Customer</Heading>
                <th scope="col">Products</th>
                <Heading by="total" sort={sort} onSort={setSort} end>Total</Heading>
              </tr>
            </thead>
            <tbody>
              {orders.map((order) => (
                <tr key={order.order_ref}>
                  <th scope="row" className="nowrap">{order.order_ref}</th>
                  <td className="nowrap">{order.order_date}</td>
                  <td className="who">
                    {order.customer}
                    <div className="hint">{order.city}</div>
                  </td>
                  <td className="items">{order.products}</td>
                  <td className="end">{money(order.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {problem && <Note error>{problem}</Note>}
      <div className="actions">
        <span className="hint" aria-live="polite">
          {orders.length} shown{cursor ? "" : ", no more"}
          {sort && cursor ? ". Sorting covers only these; load more for older orders." : ""}
        </span>
        {cursor && canCallTools(app) && (
          <button className="quiet" onClick={loadMore} disabled={busy}>
            {busy ? "Loading…" : "Load more"}
          </button>
        )}
      </div>
    </div>
  );
}

mount<Filters>("stockroom-orders", (screen) => <Orders {...screen} />);
