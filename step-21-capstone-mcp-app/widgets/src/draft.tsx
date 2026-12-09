// The user's draft order, as their Durable Object holds it. It only shows the
// draft: submitting goes through the chat, so the confirmation is never skipped.
import { DataTable, type Column } from "./blocks/table";
import { dataOf, Header, money, mount, Note, number, type Screen } from "./shared";

interface Line {
  product: string;
  quantity: number;
  unit_cost: number;
}
export interface DraftResult {
  draft: {
    supplier: string | null;
    items: Line[];
    estimated_total: number;
    awaiting_submit_retry: boolean;
    expires_at: string;
  } | null;
}

const COLUMNS: Column<Line>[] = [
  { key: "product", label: "Product", sortBy: (l) => l.product, ascendingFirst: true, show: (l) => l.product },
  { key: "quantity", label: "Quantity", end: true, sortBy: (l) => l.quantity, show: (l) => number(l.quantity) },
  { key: "price", label: "Cost", end: true, show: (l) => money(l.unit_cost) },
  { key: "line", label: "Line total", end: true, sortBy: (l) => l.quantity * l.unit_cost, show: (l) => money(l.quantity * l.unit_cost) },
];

function DraftScreen({ result }: Screen<unknown>) {
  const { draft } = dataOf<DraftResult>(result);
  if (!draft) return <Note>You have no draft purchase order. Ask in the chat to start one.</Note>;
  const kept = new Date(draft.expires_at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });

  return (
    <div className="stack">
      <Header title="Draft purchase order" lead={draft.supplier ? `To ${draft.supplier}` : "No supplier chosen yet"} />
      {draft.items.length === 0 ? (
        <Note>No products yet.</Note>
      ) : (
        <DataTable
          label="Draft purchase order lines"
          columns={COLUMNS}
          rows={draft.items}
          rowKey={(l) => l.product}
          footer={
            <tr>
              <th scope="row" colSpan={3}>Estimated total</th>
              <td className="end"><strong>{money(draft.estimated_total)}</strong></td>
            </tr>
          }
        />
      )}
      {draft.awaiting_submit_retry && <Note error>A submit didn't finish. Ask in the chat to submit it again.</Note>}
      <p className="hint">
        Not a purchase order until you submit it in the chat. Kept until {kept} unless you change it.
      </p>
    </div>
  );
}

mount("stockroom-draft", (screen) => <DraftScreen {...screen} />);
