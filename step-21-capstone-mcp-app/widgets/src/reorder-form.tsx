// The reorder form. Low products arrive with a quantity filled in. The user
// picks a supplier, adjusts the lines, checks them, and only then "Save order"
// calls save_reorder_form. The server prices the order and checks everything again.
import { useState } from "react";
import { Select } from "./blocks/select";
import { canCallTools, dataOf, Header, money, mount, Note, textOf, type Screen, type ToolResult } from "./shared";

interface Options {
  suppliers: { name: string; email: string; city: string }[];
  products: { sku: string; name: string; supplier: string; unit_cost: number; on_hand: number; suggested_qty: number }[];
  cut: boolean;
}
interface Prefill {
  supplier?: string;
  items?: { product: string; quantity?: number }[];
}
interface Saved {
  po_ref: string;
  created_date: string;
  supplier: string;
  status: string;
  items: { product: string; quantity: number; unit_cost: number }[];
  total: number;
}
interface Line {
  key: number;
  sku: string;
  quantity: string;
}

/** The only entry that contains the words, so a vague prefill picks nothing. */
function match<Entry>(entries: Entry[], words: string | undefined, text: (entry: Entry) => string[]) {
  if (!words) return undefined;
  const wanted = words.toLowerCase();
  const exact = entries.filter((e) => text(e).some((t) => t.toLowerCase() === wanted));
  const found = exact.length ? exact : entries.filter((e) => text(e).some((t) => t.toLowerCase().includes(wanted)));
  return found.length === 1 ? found[0] : undefined;
}

type Step =
  | { name: "edit" }
  | { name: "review" }
  | { name: "saving" }
  | { name: "saved"; order: Saved }
  /** We can't tell whether it was saved, so saving again is not offered. */
  | { name: "unknown"; message: string };

function ReorderForm({ app, input, result }: Screen<Prefill>) {
  const { suppliers, products, cut } = dataOf<Options>(result);
  // Nothing named in the request: start from the low products of the supplier
  // with the most of them, each at its suggested quantity. (One order goes to
  // one supplier, so the other suppliers' low products need their own order.)
  const asked = Boolean(input.supplier) || Boolean(input.items?.length);
  const lowSupplier = (() => {
    const counts = new Map<string, number>();
    for (const p of products) if (p.suggested_qty > 0) counts.set(p.supplier, (counts.get(p.supplier) ?? 0) + 1);
    return [...counts.entries()].sort((x, y) => y[1] - x[1])[0]?.[0];
  })();
  const [supplier, setSupplier] = useState(
    () =>
      match(suppliers, input.supplier, (s) => [s.name, s.email])?.email ??
      (asked ? "" : (suppliers.find((s) => s.name === lowSupplier)?.email ?? "")),
  );
  const [lines, setLines] = useState<Line[]>(() => {
    const filled = (input.items ?? []).flatMap((item, key) => {
      const found = match(products, item.product, (p) => [p.sku, p.name]);
      return found ? [{ key, sku: found.sku, quantity: String(item.quantity ?? 1) }] : [];
    });
    if (filled.length) return filled;
    if (!asked && lowSupplier) {
      const low = products.filter((p) => p.supplier === lowSupplier && p.suggested_qty > 0).slice(0, 20);
      if (low.length) return low.map((p, key) => ({ key, sku: p.sku, quantity: String(p.suggested_qty) }));
    }
    return [{ key: 0, sku: "", quantity: "1" }];
  });
  const [step, setStep] = useState<Step>({ name: "edit" });
  const [problem, setProblem] = useState("");
  const [recent, setRecent] = useState("");
  // One key for this form, so a double press or a retry can't save a second order.
  const [key] = useState(() => crypto.randomUUID());

  const seller = suppliers.find((s) => s.email === supplier);
  // Only this supplier's products can go on its order.
  const choices = products.filter((p) => !seller || p.supplier === seller.name);
  const priced = lines.map((line) => {
    const product = products.find((p) => p.sku === line.sku);
    return { ...line, product, count: Number(line.quantity), cost: product?.unit_cost ?? 0 };
  });
  const total = priced.reduce((sum, line) => sum + line.cost * (line.count || 0), 0);

  function change(key: number, part: Partial<Line>) {
    setLines((all) => all.map((line) => (line.key === key ? { ...line, ...part } : line)));
  }

  function review() {
    if (!seller) return setProblem("Choose a supplier.");
    if (priced.some((line) => !line.product)) return setProblem("Choose a product on every line, or remove the line.");
    if (priced.some((line) => line.product!.supplier !== seller.name)) {
      return setProblem(`Every product must be sold by ${seller.name}.`);
    }
    if (priced.some((line) => !Number.isInteger(line.count) || line.count < 1 || line.count > 100_000)) {
      return setProblem("Each quantity must be a whole number from 1 to 100,000.");
    }
    if (new Set(priced.map((line) => line.sku)).size !== priced.length) {
      return setProblem("A product is listed twice. Put its whole quantity on one line.");
    }
    setProblem("");
    setStep({ name: "review" });
  }

  async function save() {
    setStep({ name: "saving" });
    setProblem("");
    let answer: ToolResult;
    try {
      answer = await app.callServerTool({
        name: "save_reorder_form",
        arguments: {
          supplier,
          items: priced.map((l) => ({ product: l.sku, quantity: l.count })),
          idempotency_key: key,
        },
      });
    } catch (error) {
      return setStep({ name: "unknown", message: (error as Error).message });
    }
    if (answer.isError || !answer.structuredContent) {
      const message = textOf(answer);
      // The server says so when it is certain. Anything else may have saved.
      if (!message.startsWith("Nothing was saved")) return setStep({ name: "unknown", message });
      setProblem(message);
      return setStep({ name: "edit" });
    }
    const order = answer.structuredContent as unknown as Saved;
    setStep({ name: "saved", order });
    // Tells the model quietly, so it doesn't record the same order again.
    if (app.getHostCapabilities()?.updateModelContext) {
      await app
        .updateModelContext({
          content: [
            {
              type: "text",
              text: `The user saved purchase order ${order.po_ref} to ${order.supplier}, total ${order.total}, with the reorder form. Don't record it again.`,
            },
          ],
        })
        .catch(() => {});
    }
  }

  async function checkRecent() {
    try {
      const answer = await app.callServerTool({ name: "list_purchase_orders", arguments: { limit: 5 } });
      setRecent(textOf(answer));
    } catch {
      setRecent("Couldn't read the orders. Ask in the chat to list recent purchase orders.");
    }
  }

  if (!canCallTools(app)) {
    return <Note>This chat app can't save from a screen. Tell the assistant the supplier, products and quantities instead.</Note>;
  }

  if (step.name === "saved") {
    const { order } = step;
    return (
      <div className="stack">
        <Header title={`Purchase order ${order.po_ref} saved`} lead={`${order.supplier}, ${order.created_date}`} />
        <Summary rows={order.items.map((i) => ({ product: i.product, quantity: i.quantity, cost: i.unit_cost }))} total={order.total} />
        <p className="hint">Status: {order.status.replaceAll("_", " ")}. Ask in the chat where it is, or to approve it if you are a manager.</p>
      </div>
    );
  }

  if (step.name === "unknown") {
    return (
      <div className="stack">
        <Header title="Check before trying again" />
        <Note error>
          {step.message}
          {"\n"}The order may or may not have been saved.
        </Note>
        <div>
          <button className="quiet" onClick={checkRecent}>Show recent orders</button>
        </div>
        {recent && <Note>{recent}</Note>}
      </div>
    );
  }

  if (step.name === "review" || step.name === "saving") {
    return (
      <div className="stack">
        <Header title="Check your order" lead={`${seller!.name}, ${seller!.city} (${seller!.email})`} />
        <Summary rows={priced.map((l) => ({ product: l.product!.name, quantity: l.count, cost: l.cost }))} total={total} />
        <p className="hint">Saving can't be undone from here. The server sets the final cost from the catalogue, and a large order waits for a manager.</p>
        <div className="actions">
          <button className="quiet" onClick={() => setStep({ name: "edit" })} disabled={step.name === "saving"}>Back</button>
          <button onClick={save} disabled={step.name === "saving"}>{step.name === "saving" ? "Saving…" : "Save order"}</button>
        </div>
      </div>
    );
  }

  return (
    // Not a <form>: a host's sandbox may block form submission.
    <div className="stack">
      <Header title="Reorder stock" lead="Nothing is saved until you check it and press Save order." />
      <Select
        label="Supplier"
        placeholder="Choose a supplier"
        value={supplier}
        onChange={(email) => {
          setSupplier(email);
          // A line for another supplier's product can't stay.
          const next = suppliers.find((s) => s.email === email);
          setLines((all) => all.map((l) => (products.find((p) => p.sku === l.sku)?.supplier === next?.name ? l : { ...l, sku: "" })));
        }}
        options={suppliers.map((s) => ({ value: s.email, label: s.name, detail: s.city }))}
      />
      {lines.map((line, index) => (
        <div className="line" key={line.key}>
          <Select
            label={`Product ${index + 1}`}
            placeholder="Choose a product"
            value={line.sku}
            onChange={(sku) => {
              const found = products.find((p) => p.sku === sku);
              change(line.key, { sku, ...(found?.suggested_qty ? { quantity: String(found.suggested_qty) } : {}) });
            }}
            options={choices.map((p) => ({ value: p.sku, label: p.name, detail: `${p.on_hand} on hand · ${money(p.unit_cost)}` }))}
          />
          <label>
            Quantity
            <input type="number" inputMode="numeric" min={1} max={100000} value={line.quantity} onChange={(e) => change(line.key, { quantity: e.target.value })} />
          </label>
          {lines.length > 1 && (
            /* On a narrow screen only the icon shows. The label names it either way. */
            <button type="button" className="quiet remove" aria-label={`Remove product ${index + 1}`} onClick={() => setLines((all) => all.filter((l) => l.key !== line.key))}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M4 7h16M10 11v6M14 11v6M5 7l1 13h12l1-13M9 7V4h6v3" />
              </svg>
              <span>Remove</span>
            </button>
          )}
        </div>
      ))}
      {cut && <p className="hint">The lists are long and show only the first entries. For others, ask in the chat.</p>}
      {problem && <Note error>{problem}</Note>}
      <div className="actions">
        <button
          type="button"
          className="quiet"
          disabled={lines.length >= 20}
          onClick={() => setLines((all) => [...all, { key: Math.max(...all.map((l) => l.key)) + 1, sku: "", quantity: "1" }])}
        >
          Add a product
        </button>
        <button type="button" onClick={review}>Review order · {money(total)}</button>
      </div>
    </div>
  );
}

function Summary({ rows, total }: { rows: { product: string; quantity: number; cost: number }[]; total: number }) {
  return (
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
          {rows.map((row) => (
            <tr key={row.product}>
              <th scope="row">{row.product}</th>
              <td className="end">{row.quantity}</td>
              <td className="end">{money(row.cost)}</td>
              <td className="end">{money(row.cost * row.quantity)}</td>
            </tr>
          ))}
          <tr>
            <th scope="row" colSpan={3}>Total</th>
            <td className="end"><strong>{money(total)}</strong></td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

mount<Prefill>("stockroom-reorder-form", (screen) => <ReorderForm {...screen} />);
