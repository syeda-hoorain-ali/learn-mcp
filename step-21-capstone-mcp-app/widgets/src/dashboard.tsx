// The inventory dashboard: stock value, how many products are low or out,
// purchase orders still on their way, the products furthest below their
// reorder point, and stock by category and supplier.
import { BarChart } from "./blocks/bars";
import { KpiRow } from "./blocks/kpi";
import { DataTable, type Column } from "./blocks/table";
import { dataOf, Header, mount, Note, number, type Screen } from "./shared";

interface Product {
  sku: string;
  name: string;
  supplier: string;
  on_hand: number;
  reorder_point: number;
  suggested_qty: number;
}
interface Group {
  label: string;
  products: number;
  units: number;
  value: number;
  low: number;
}
export interface Dashboard {
  currency: string;
  totals: {
    products: number;
    units: number;
    stock_value: number;
    low: number;
    out_of_stock: number;
    open_orders: number;
    open_value: number;
  };
  low_products: Product[];
  by_category: Group[];
  by_supplier: Group[];
}

const COLUMNS: Column<Product>[] = [
  {
    key: "name",
    label: "Product",
    className: "who",
    show: (p) => (
      <>
        {p.name}
        <div className="hint">{p.sku} · {p.supplier}</div>
      </>
    ),
  },
  { key: "on_hand", label: "On hand", end: true, show: (p) => number(p.on_hand) },
  { key: "point", label: "Reorder at", end: true, show: (p) => number(p.reorder_point) },
  { key: "suggested", label: "Order now", end: true, show: (p) => (p.suggested_qty ? number(p.suggested_qty) : "–") },
];

function DashboardScreen({ result }: Screen<unknown>) {
  const data = dataOf<Dashboard>(result);
  const { totals: t } = data;
  const money = { currency: data.currency };
  return (
    <div className="stack">
      <Header title="Inventory dashboard" lead={`${number(t.products)} products, ${number(t.units)} units on hand`} />
      <KpiRow
        items={[
          { label: "Stock value", value: t.stock_value, format: money },
          { label: "Low products", value: t.low, format: "number" },
          { label: "Out of stock", value: t.out_of_stock, format: "number" },
          { label: "On order", value: t.open_value, format: money },
        ]}
      />
      <p className="hint">{t.open_orders} purchase orders are still on their way.</p>
      {data.low_products.length === 0 ? (
        <Note>Nothing is below its reorder point.</Note>
      ) : (
        <section className="stack">
          <h2>Furthest below reorder point</h2>
          <DataTable label="Low products" columns={COLUMNS} rows={data.low_products} rowKey={(p) => p.sku} searchText={(p) => `${p.name} ${p.sku} ${p.supplier}`} mark={(p) => (p.on_hand === 0 ? "out" : "low")} />
        </section>
      )}
      <div className="pair">
        <BarChart title="Stock value by category" heading="Category" measure="Value" format={money} rows={data.by_category.map((g) => ({ label: g.label, value: g.value }))} />
        <BarChart title="Stock value by supplier" heading="Supplier" measure="Value" format={money} rows={data.by_supplier.map((g) => ({ label: g.label, value: g.value }))} />
      </div>
    </div>
  );
}

mount("stockroom-dashboard", (screen) => <DashboardScreen {...screen} />);
