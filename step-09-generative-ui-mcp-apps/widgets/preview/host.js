// A pretend chat app, to look at the screens on your computer with made-up data.
// It speaks the same standard MCP Apps messages as a real one, and gives the
// screen the strictest frame: scripts only.
import { AppBridge, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";

const query = new URLSearchParams(location.search);
const screen = query.get("screen") ?? "orders";
const theme = query.get("theme") ?? "light";
const phone = query.get("width") === "phone";
if (theme === "dark") document.body.className = "dark";

const SCREENS = { orders: "Orders table", chart: "Sales chart", form: "Order form", error: "An error" };
const link = (to, text, current) =>
  `<a href="?${new URLSearchParams({ width: phone ? "phone" : "wide", ...to })}" ${current ? "aria-current=page" : ""}>${text}</a>`;
document.getElementById("nav").innerHTML = [
  ...Object.entries(SCREENS).map(([key, name]) => link({ screen: key, theme }, name, key === screen)),
  link({ screen, theme: theme === "dark" ? "light" : "dark" }, theme === "dark" ? "Light theme" : "Dark theme"),
  link({ screen, theme, width: phone ? "wide" : "phone" }, phone ? "Wide screen" : "Phone width"),
].join("");

const log = (line) => (document.getElementById("log").textContent += line + "\n");
const ok = (structuredContent) => ({ content: [{ type: "text", text: "ok" }], structuredContent });

const customers = [
  { name: "Corner Shop", email: "corner@shop.example", city: "Lahore" },
  { name: "Sunrise Mart", email: "sunrise@mart.example", city: "Karachi" },
  { name: "Hill View Store", email: "hill@view.example", city: "Murree" },
];
const products = [
  { name: "A4 Paper Ream", price: 950 },
  { name: "Bubble Wrap Roll", price: 1200 },
  { name: "Stapler", price: 650 },
];

const order = (n) => ({
  order_ref: `SO-${n}`,
  order_date: `2026-11-${String((n % 28) + 1).padStart(2, "0")}`,
  customer: customers[n % 3].name,
  city: customers[n % 3].city,
  products: `A4 Paper Ream x ${(n % 4) + 1}, Stapler x ${(n % 5) + 1}`,
  total: 950 * ((n % 4) + 1) + 650 * ((n % 5) + 1),
});
const page = (from, count, next_cursor) =>
  ok({ orders: Array.from({ length: count }, (_, i) => order(from - i)), next_cursor });

function summary(group_by) {
  const labels = {
    month: ["2026-11", "2026-10", "2026-09", "2026-08", "2026-07"],
    product: products.map((p) => p.name),
    customer: customers.map((c) => c.name),
  }[group_by];
  const rows = labels.map((label, i) => ({ label, orders: 40 - i * 6, units: 300 - i * 45, revenue: 91000 - i * 14000 }));
  const sum = (key) => rows.reduce((total, row) => total + row[key], 0);
  return ok({ group_by, rows, groups: rows.length, totals: { orders: sum("orders"), units: sum("units"), revenue: sum("revenue") } });
}

function saved({ customer, items }) {
  const lines = items.map((i) => ({ ...i, unit_price: products.find((p) => p.name === i.product).price }));
  return ok({
    order_ref: "SO-1051",
    order_date: new Date().toISOString().slice(0, 10),
    customer: customers.find((c) => c.email === customer).name,
    items: lines,
    total: lines.reduce((total, l) => total + l.quantity * l.unit_price, 0),
  });
}

const CASES = {
  orders: ["orders", {}, page(1050, 5, "next")],
  chart: ["sales-chart", { group_by: "month" }, summary("month")],
  form: ["order-form", { customer: "corner", items: [{ product: "stapler", quantity: 3 }] }, ok({ customers, products, cut: false })],
  error: ["orders", {}, { isError: true, content: [{ type: "text", text: "Could not list the orders just now. Wait a few seconds, then try again." }] }],
};
const [file, input, result] = CASES[screen] ?? CASES.orders;

const frame = document.getElementById("frame");
// About what a chat leaves for a screen on a small phone.
if (phone) frame.style.maxWidth = "340px";
const bridge = new AppBridge(
  null,
  { name: "preview", version: "1.0.0" },
  { serverTools: {}, updateModelContext: { text: {} } },
  { hostContext: { theme } },
);
bridge.oncalltool = async ({ name, arguments: args }) => {
  log(`tool called: ${name} ${JSON.stringify(args)}`);
  if (name === "list_orders") return args.cursor ? page(1045, 3, null) : page(1050, 5, null);
  if (name === "get_sales_summary") return summary(args.group_by);
  return saved(args);
};
bridge.onupdatemodelcontext = async (params) => (log(`model told: ${params.content[0].text}`), {});
bridge.onsizechange = ({ height }) => height && (frame.style.height = `${height}px`);
bridge.oninitialized = async () => {
  await bridge.sendToolInput({ arguments: input });
  await bridge.sendToolResult(result);
};

const html = await (await fetch(`./widgets/${file}.html`)).text();
await bridge.connect(new PostMessageTransport(frame.contentWindow, frame.contentWindow));
frame.srcdoc = html;
