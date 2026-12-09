// One purchase order as a card. A manager sees an Approve and a Refuse button
// while it waits; they call approve_purchase_order, which confirms with the
// user and checks the role again on the server. A sent order has a "Mark
// received" button that calls record_delivery the same way.
import { useState } from "react";
import { Stages } from "./blocks/stages";
import { canCallTools, dataOf, Header, money, mount, Note, STATUS_LABELS, textOf, type Screen, type ToolResult } from "./shared";

interface Line {
  sku: string;
  product: string;
  quantity: number;
  unit_cost: number;
}
interface Order {
  po_ref: string;
  created_date: string;
  supplier: string;
  supplier_email: string;
  lead_days: number;
  status: string;
  progress: string;
  reason: string | null;
  total: number;
  lines: Line[];
  can_approve: boolean;
  can_record_delivery: boolean;
}

const STAGES = ["Created", "Approved", "Sent", "Received"];
const DONE: Record<string, number> = { pending_approval: 1, approved: 2, sent: 3, received: 4 };

function PoCard({ app, result }: Screen<unknown>) {
  const order = dataOf<Order>(result);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  const done = DONE[order.status];

  async function act(name: string, args: Record<string, unknown>) {
    setBusy(true);
    setMessage("");
    let answer: ToolResult;
    try {
      answer = await app.callServerTool({ name, arguments: { po_ref: order.po_ref, ...args } });
    } catch (error) {
      setFailed(true);
      setMessage((error as Error).message);
      return setBusy(false);
    }
    // A tool that needs the user's confirmation answers with its question
    // in text. The model asks it in the chat, so we only pass it on.
    setFailed(Boolean(answer.isError));
    setMessage(textOf(answer));
    setBusy(false);
  }

  return (
    <div className="stack">
      <Header title={`Purchase order ${order.po_ref}`} lead={`${order.supplier}, ${order.created_date}`} />
      {done !== undefined && <Stages stages={STAGES} done={done} />}
      <Note error={order.status === "failed" || order.status === "refused"}>
        {STATUS_LABELS[order.status] ?? order.status}. {order.reason ?? order.progress}
      </Note>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              <th scope="col">Product</th>
              <th scope="col" className="end">Quantity</th>
              <th scope="col" className="end">Cost</th>
              <th scope="col" className="end">Amount</th>
            </tr>
          </thead>
          <tbody>
            {order.lines.map((l) => (
              <tr key={l.sku}>
                <th scope="row">{l.product}<div className="hint">{l.sku}</div></th>
                <td className="end">{l.quantity}</td>
                <td className="end">{money(l.unit_cost)}</td>
                <td className="end">{money(l.unit_cost * l.quantity)}</td>
              </tr>
            ))}
            <tr>
              <th scope="row" colSpan={3}>Total</th>
              <td className="end"><strong>{money(order.total)}</strong></td>
            </tr>
          </tbody>
        </table>
      </div>
      <p className="hint">Supplier {order.supplier_email}, usually delivers in {order.lead_days} days.</p>
      {message && <Note error={failed}>{message}</Note>}
      {canCallTools(app) && (order.can_approve || order.can_record_delivery) && (
        <div className="actions">
          {order.can_approve && (
            <>
              <button className="quiet" disabled={busy} onClick={() => act("approve_purchase_order", { decision: "refuse" })}>Refuse</button>
              <button disabled={busy} onClick={() => act("approve_purchase_order", { decision: "approve" })}>Approve</button>
            </>
          )}
          {order.can_record_delivery && (
            <button disabled={busy} onClick={() => act("record_delivery", {})}>Mark received</button>
          )}
        </div>
      )}
    </div>
  );
}

mount("stockroom-po-card", (screen) => <PoCard {...screen} />);
