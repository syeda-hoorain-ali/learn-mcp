// The purchase orders table. It shows the page list_purchase_orders returned,
// and "Load more" asks for the next page with the same filters.
import { useState } from "react";
import { DataTable, type Column } from "./blocks/table";
import { callTool, canCallTools, dataOf, Header, money, mount, Note, STATUS_LABELS, type Screen } from "./shared";

interface Order {
  po_ref: string;
  created_date: string;
  supplier: string;
  status: string;
  progress: string;
  reason: string | null;
  products: string;
  total: number;
}
interface Page {
  orders: Order[];
  next_cursor: string | null;
}
type Filters = Record<string, unknown>;

const COLUMNS: Column<Order>[] = [
  { key: "ref", label: "Order", className: "nowrap", sortBy: (o) => o.po_ref, show: (o) => o.po_ref },
  { key: "date", label: "Date", className: "nowrap", sortBy: (o) => o.created_date, show: (o) => o.created_date },
  { key: "supplier", label: "Supplier", className: "who", sortBy: (o) => o.supplier, ascendingFirst: true, show: (o) => o.supplier },
  {
    key: "status",
    label: "Status",
    sortBy: (o) => o.status,
    ascendingFirst: true,
    show: (o) => (
      <>
        {STATUS_LABELS[o.status] ?? o.status}
        {o.reason && <div className="hint">{o.reason}</div>}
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

  async function loadMore() {
    setBusy(true);
    setProblem("");
    try {
      const page = await callTool<Page>(app, "list_purchase_orders", { ...input, cursor });
      setMore((shown) => [...shown, ...page.orders]);
      setCursor(page.next_cursor);
    } catch (error) {
      setProblem((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const filters = [
    input.status && `status “${STATUS_LABELS[String(input.status)] ?? input.status}”`,
    input.supplier && `supplier “${input.supplier}”`,
    input.product && `product “${input.product}”`,
  ].filter(Boolean);

  return (
    <div className="stack">
      <Header title="Purchase orders" lead={`Newest first${filters.length ? `, ${filters.join(", ")}` : ""}`} />
      {orders.length === 0 ? (
        <Note>No purchase orders match those filters.</Note>
      ) : (
        <DataTable
          label="Purchase orders"
          className="orders"
          columns={COLUMNS}
          rows={orders}
          rowKey={(o) => o.po_ref}
          mark={(o) => (o.status === "pending_approval" ? "waiting" : null)}
          onSorted={setSorted}
        />
      )}
      {problem && <Note error>{problem}</Note>}
      <div className="actions">
        <span className="hint" aria-live="polite">
          {orders.length} shown{cursor ? "" : ", no more"}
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

mount<Filters>("stockroom-purchase-orders", (screen) => <Orders {...screen} />);
