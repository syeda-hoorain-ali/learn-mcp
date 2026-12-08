// The orders table. It shows the page list_orders returned, marks orders at or
// over the company's large-sale amount, and "Load more" asks for the next page
// with the same filters.
import { useState } from "react";
import { DataTable, type Column } from "./blocks/table";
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
  /** The company's large-sale amount, when the tool sends it. */
  large_order?: number | null;
}
type Filters = Record<string, unknown>;

const COLUMNS: Column<Order>[] = [
  { key: "ref", label: "Order", className: "nowrap", sortBy: (o) => o.order_ref, show: (o) => o.order_ref },
  { key: "date", label: "Date", className: "nowrap", sortBy: (o) => o.order_date, show: (o) => o.order_date },
  {
    key: "customer",
    label: "Customer",
    className: "who",
    sortBy: (o) => o.customer,
    ascendingFirst: true,
    show: (o) => (
      <>
        {o.customer}
        <div className="hint">{o.city}</div>
      </>
    ),
  },
  { key: "products", label: "Products", className: "items", show: (o) => o.products },
  { key: "total", label: "Total", end: true, sortBy: (o) => o.total, show: (o) => money(o.total) },
];

function Orders({ app, input, result }: Screen<Filters>) {
  const first = dataOf<Page>(result);
  const [more, setMore] = useState<Order[]>([]);
  const [cursor, setCursor] = useState(first.next_cursor);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [sorted, setSorted] = useState(false);
  const orders = [...first.orders, ...more];
  const large = first.large_order ?? null;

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
  const largeCount = large ? orders.filter((o) => o.total >= large).length : 0;

  return (
    <div className="stack">
      <Header title="Orders" lead={`Newest first${filters.length ? `, ${filters.join(", ")}` : ""}`} />
      {orders.length === 0 ? (
        <Note>No orders match those filters.</Note>
      ) : (
        <DataTable
          label="Orders"
          className="orders"
          columns={COLUMNS}
          rows={orders}
          rowKey={(o) => o.order_ref}
          mark={large ? (o) => (o.total >= large ? "large" : null) : undefined}
          onSorted={setSorted}
        />
      )}
      {problem && <Note error>{problem}</Note>}
      <div className="actions">
        <span className="hint" aria-live="polite">
          {orders.length} shown{cursor ? "" : ", no more"}
          {large ? `. ${largeCount} at or over the large-sale amount of ${money(large)}` : ""}
          {sorted && cursor ? ". Sorting covers only these; load more for older orders." : ""}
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
