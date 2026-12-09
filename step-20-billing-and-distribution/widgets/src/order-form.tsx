// The order form. The user fills it in, checks it, and only then "Save order"
// calls save_order_form. The server prices the order and checks the company again.
import { useState } from "react";
import { Select } from "./blocks/select";
import { canCallTools, dataOf, Header, money, mount, Note, textOf, type Screen, type ToolResult } from "./shared";

interface Options {
  customers: { name: string; email: string; city: string }[];
  products: { name: string; price: number }[];
  cut: boolean;
}
interface Prefill {
  customer?: string;
  items?: { product: string; quantity?: number }[];
}
interface Saved {
  order_ref: string;
  order_date: string;
  customer: string;
  items: { product: string; quantity: number; unit_price: number }[];
  total: number;
}
interface Line {
  key: number;
  product: string;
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

function OrderForm({ app, input, result }: Screen<Prefill>) {
  const { customers, products, cut } = dataOf<Options>(result);
  const [customer, setCustomer] = useState(
    () => match(customers, input.customer, (c) => [c.name, c.email])?.email ?? "",
  );
  const [lines, setLines] = useState<Line[]>(() => {
    const filled = (input.items ?? []).map((item, key) => ({
      key,
      product: match(products, item.product, (p) => [p.name])?.name ?? "",
      quantity: String(item.quantity ?? 1),
    }));
    return filled.length ? filled : [{ key: 0, product: "", quantity: "1" }];
  });
  const [step, setStep] = useState<Step>({ name: "edit" });
  const [problem, setProblem] = useState("");
  const [recent, setRecent] = useState("");
  // One key for this form, so a double press or a retry can't save a second order.
  const [key] = useState(() => crypto.randomUUID());

  const buyer = customers.find((c) => c.email === customer);
  const priced = lines.map((line) => ({
    ...line,
    count: Number(line.quantity),
    price: products.find((p) => p.name === line.product)?.price ?? 0,
  }));
  const total = priced.reduce((sum, line) => sum + line.price * (line.count || 0), 0);

  function change(key: number, part: Partial<Line>) {
    setLines((all) => all.map((line) => (line.key === key ? { ...line, ...part } : line)));
  }

  function review() {
    if (!buyer) return setProblem("Choose a customer.");
    if (priced.some((line) => !line.product)) return setProblem("Choose a product on every line, or remove the line.");
    if (priced.some((line) => !Number.isInteger(line.count) || line.count < 1 || line.count > 10_000)) {
      return setProblem("Each quantity must be a whole number from 1 to 10,000.");
    }
    if (new Set(priced.map((line) => line.product)).size !== priced.length) {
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
        name: "save_order_form",
        arguments: {
          customer,
          items: priced.map((l) => ({ product: l.product, quantity: l.count })),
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
              text: `The user saved order ${order.order_ref} for ${order.customer}, total ${order.total}, with the order form. Don't record it again.`,
            },
          ],
        })
        .catch(() => {});
    }
  }

  async function checkRecent() {
    try {
      const answer = await app.callServerTool({ name: "list_orders", arguments: { limit: 5 } });
      setRecent(textOf(answer));
    } catch {
      setRecent("Couldn't read the orders. Ask in the chat to list recent orders.");
    }
  }

  if (!canCallTools(app)) {
    return <Note>This chat app can't save from a screen. Tell the assistant the customer, products and quantities instead.</Note>;
  }

  if (step.name === "saved") {
    const { order } = step;
    return (
      <div className="stack">
        <Header title={`Order ${order.order_ref} saved`} lead={`${order.customer}, ${order.order_date}`} />
        <Summary rows={order.items.map((i) => ({ product: i.product, quantity: i.quantity, price: i.unit_price }))} total={order.total} />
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
        <Header title="Check your order" lead={`${buyer!.name}, ${buyer!.city} (${buyer!.email})`} />
        <Summary rows={priced.map((l) => ({ product: l.product, quantity: l.count, price: l.price }))} total={total} />
        <p className="hint">Saving can't be undone from here. The server sets the final price from the catalog.</p>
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
      <Header title="New order" lead="Nothing is saved until you check it and press Save order." />
      <Select
        label="Customer"
        placeholder="Choose a customer"
        value={customer}
        onChange={setCustomer}
        options={customers.map((c) => ({ value: c.email, label: c.name, detail: c.city }))}
      />
      {lines.map((line, index) => (
        <div className="line" key={line.key}>
          <Select
            label={`Product ${index + 1}`}
            placeholder="Choose a product"
            value={line.product}
            onChange={(product) => change(line.key, { product })}
            options={products.map((p) => ({ value: p.name, label: p.name, detail: money(p.price) }))}
          />
          <label>
            Quantity
            <input type="number" inputMode="numeric" min={1} max={10000} value={line.quantity} onChange={(e) => change(line.key, { quantity: e.target.value })} />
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
          onClick={() => setLines((all) => [...all, { key: Math.max(...all.map((l) => l.key)) + 1, product: "", quantity: "1" }])}
        >
          Add a product
        </button>
        <button type="button" onClick={review}>Review order · {money(total)}</button>
      </div>
    </div>
  );
}

function Summary({ rows, total }: { rows: { product: string; quantity: number; price: number }[]; total: number }) {
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr>
            <th scope="col">Product</th>
            <th scope="col" className="end">Quantity</th>
            <th scope="col" className="end">Price</th>
            <th scope="col" className="end">Amount</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.product}>
              <th scope="row">{row.product}</th>
              <td className="end">{row.quantity}</td>
              <td className="end">{money(row.price)}</td>
              <td className="end">{money(row.price * row.quantity)}</td>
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

mount<Prefill>("stockroom-order-form", (screen) => <OrderForm {...screen} />);
