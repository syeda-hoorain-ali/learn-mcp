// One purchase order as a card. A manager sees an Approve and a Refuse button
// while it waits, and a sent order has a "Mark received" button. The person's
// click is the confirmation, so they call the card's own tools, which the app
// hides from the model; the server still checks the role and the order.
import { useState } from "react";
import { Stages } from "./blocks/stages";
import { callTool, canCallTools, dataOf, Header, money, mount, Note, STATUS_LABELS, textOf, type Screen, type ToolResult } from "./shared";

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

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

function PoCard({ app, result }: Screen<unknown>) {
  const [order, setOrder] = useState(() => dataOf<Order>(result));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  const done = DONE[order.status];

  /** The order's workflow acts a moment after the click, so look again until it has moved on. */
  async function refresh(from: string) {
    for (let tries = 0; tries < 8; tries++) {
      await wait(1000);
      try {
        const now = await callTool<Order>(app, "get_purchase_order", { po_ref: order.po_ref });
        setOrder(now);
        if (now.status !== from && now.status !== "approved") return setMessage("");
      } catch {
        return;
      }
    }
  }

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
    // The click was the person's confirmation, so the card's own tools act at once.
    setFailed(Boolean(answer.isError));
    setMessage(textOf(answer));
    if (!answer.isError) await refresh(order.status);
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
              <button className="quiet" disabled={busy} onClick={() => act("approve_from_card", { decision: "refuse" })}>Refuse</button>
              <button disabled={busy} onClick={() => act("approve_from_card", { decision: "approve" })}>Approve</button>
            </>
          )}
          {order.can_record_delivery && (
            <button disabled={busy} onClick={() => act("receive_from_card", {})}>Mark received</button>
          )}
        </div>
      )}
    </div>
  );
}

mount("stockroom-po-card", (screen) => <PoCard {...screen} />);
