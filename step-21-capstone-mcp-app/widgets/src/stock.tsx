// The stock table: what is on hand, what is low and what to reorder. Low
// products are marked. It shows what get_stock_levels returned.
import { DataTable, type Column } from "./blocks/table";
import { dataOf, Header, mount, Note, number, type Screen } from "./shared";

interface Row {
  sku: string;
  name: string;
  category: string;
  supplier: string;
  on_hand: number;
  reorder_point: number;
  reorder_qty: number;
  on_order: number;
  status: "low" | "ok";
  suggested_qty: number;
}
interface Stock {
  rows: Row[];
  total: number;
  low: number;
}

const COLUMNS: Column<Row>[] = [
  {
    key: "name",
    label: "Product",
    className: "who",
    sortBy: (r) => r.name,
    ascendingFirst: true,
    show: (r) => (
      <>
        {r.name}
        <div className="hint">{r.sku} · {r.supplier}</div>
      </>
    ),
  },
  { key: "on_hand", label: "On hand", end: true, sortBy: (r) => r.on_hand, ascendingFirst: true, show: (r) => number(r.on_hand) },
  { key: "point", label: "Reorder at", end: true, sortBy: (r) => r.reorder_point, show: (r) => number(r.reorder_point) },
  { key: "on_order", label: "On order", end: true, sortBy: (r) => r.on_order, show: (r) => number(r.on_order) },
  { key: "suggested", label: "Order now", end: true, sortBy: (r) => r.suggested_qty, show: (r) => (r.suggested_qty ? number(r.suggested_qty) : "–") },
];

function StockScreen({ result }: Screen<unknown>) {
  const { rows, total, low } = dataOf<Stock>(result);
  return (
    <div className="stack">
      <Header title="Stock" lead={`${total} products, ${low} low`} />
      {rows.length === 0 ? (
        <Note>No products match those filters.</Note>
      ) : (
        <DataTable
          label="Stock levels"
          columns={COLUMNS}
          rows={rows}
          rowKey={(r) => r.sku}
          searchText={(r) => `${r.name} ${r.sku} ${r.supplier} ${r.category}`}
          mark={(r) => (r.on_hand === 0 ? "out" : r.status === "low" ? "low" : null)}
        />
      )}
      <p className="hint">
        {rows.length} shown{rows.length < total ? ` of ${total}. Ask in the chat for others.` : "."} “Order now” is what to reorder: a low product not already covered by an order.
      </p>
    </div>
  );
}

mount("stockroom-stock", (screen) => <StockScreen {...screen} />);
