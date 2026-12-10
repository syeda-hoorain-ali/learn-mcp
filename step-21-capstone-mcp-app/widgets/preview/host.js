// A pretend chat app, to look at the screens on your computer with made-up data.
// It speaks the same standard MCP Apps messages as a real one, and gives the
// screen the strictest frame: scripts only.
import { AppBridge, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";

const query = new URLSearchParams(location.search);
const screen = query.get("screen") ?? "dashboard";
const theme = query.get("theme") ?? "light";
const phone = query.get("width") === "phone";
if (theme === "dark") document.body.className = "dark";

const SCREENS = {
  dashboard: "Dashboard",
  stock: "Stock table",
  orders: "Purchase orders",
  card: "Order card",
  cardsent: "Sent order",
  form: "Reorder form",
  draft: "Draft order",
  import: "Import",
  plan: "Plan",
  paid: "Paid plan",
  stalled: "Stalled import",
  error: "An error",
};
const link = (to, text, current) =>
  `<a href="?${new URLSearchParams({ width: phone ? "phone" : "wide", ...to })}" ${current ? "aria-current=page" : ""}>${text}</a>`;
document.getElementById("nav").innerHTML = [
  ...Object.entries(SCREENS).map(([key, name]) => link({ screen: key, theme }, name, key === screen)),
  link({ screen, theme: theme === "dark" ? "light" : "dark" }, theme === "dark" ? "Light theme" : "Dark theme"),
  link({ screen, theme, width: phone ? "wide" : "phone" }, phone ? "Wide screen" : "Phone width"),
].join("");

const log = (line) => (document.getElementById("log").textContent += line + "\n");
const ok = (structuredContent) => ({ content: [{ type: "text", text: "ok" }], structuredContent });

const suppliers = [
  { name: "Karachi Paper Mills", email: "orders@karachipaper.example", city: "Karachi" },
  { name: "Lahore Writing Co", email: "sales@lahorewriting.example", city: "Lahore" },
  { name: "Faisalabad Packaging", email: "trade@fsdpack.example", city: "Faisalabad" },
];
const products = [
  { sku: "WB-MARK-6", name: "Whiteboard Markers (set of 6)", supplier: "Lahore Writing Co", unit_cost: 310, on_hand: 22, suggested_qty: 120 },
  { sku: "GEL-PEN-12", name: "Blue Gel Pens (box of 12)", supplier: "Lahore Writing Co", unit_cost: 320, on_hand: 14, suggested_qty: 100 },
  { sku: "A4-REAM", name: "A4 Paper Ream", supplier: "Karachi Paper Mills", unit_cost: 880, on_hand: 140, suggested_qty: 0 },
  { sku: "CARTON-20", name: "Carton Boxes (pack of 20)", supplier: "Faisalabad Packaging", unit_cost: 1260, on_hand: 31, suggested_qty: 0 },
];

const stockRows = [
  { sku: "GEL-PEN-12", name: "Blue Gel Pens (box of 12)", category: "Writing", supplier: "Lahore Writing Co", on_hand: 14, reorder_point: 30, reorder_qty: 100, on_order: 0, status: "low", suggested_qty: 100 },
  { sku: "CALC-DESK", name: "Desk Calculator", category: "Desk", supplier: "Desk Essentials Ltd", on_hand: 6, reorder_point: 10, reorder_qty: 40, on_order: 0, status: "low", suggested_qty: 40 },
  { sku: "BUBBLE-RL", name: "Bubble Wrap Roll", category: "Packaging", supplier: "Faisalabad Packaging", on_hand: 9, reorder_point: 15, reorder_qty: 50, on_order: 50, status: "low", suggested_qty: 0 },
  { sku: "WB-MARK-6", name: "Whiteboard Markers (set of 6)", category: "Writing", supplier: "Lahore Writing Co", on_hand: 22, reorder_point: 30, reorder_qty: 120, on_order: 0, status: "low", suggested_qty: 120 },
  { sku: "A4-REAM", name: "A4 Paper Ream", category: "Paper", supplier: "Karachi Paper Mills", on_hand: 140, reorder_point: 60, reorder_qty: 300, on_order: 0, status: "ok", suggested_qty: 0 },
  { sku: "STAPLES-5K", name: "Staples (box of 5000)", category: "Desk", supplier: "Desk Essentials Ltd", on_hand: 0, reorder_point: 20, reorder_qty: 100, on_order: 0, status: "low", suggested_qty: 100 },
];
const stock = ok({ rows: stockRows, total: 17, low: 5 });

const STATUSES = ["received", "sent", "pending_approval", "approved", "refused"];
const PROGRESS = {
  received: "Delivered",
  sent: "Sent to the supplier, waiting for the delivery",
  pending_approval: "Waiting for a manager",
  approved: "Approved",
  refused: "Refused by a manager",
};
const order = (n) => ({
  po_ref: `PO-${n}`,
  created_date: `2026-12-${String((n % 9) + 1).padStart(2, "0")}`,
  supplier: suppliers[n % 3].name,
  status: STATUSES[n % 5],
  progress: PROGRESS[STATUSES[n % 5]],
  reason: STATUSES[n % 5] === "refused" ? "Over the weekly budget" : null,
  products: `Blue Gel Pens x ${(n % 4) + 1}0, A4 Paper Ream x ${(n % 5) + 1}0`,
  total: 320 * ((n % 4) + 1) * 10 + 880 * ((n % 5) + 1) * 10,
});
const page = (from, count, next_cursor) =>
  ok({ orders: Array.from({ length: count }, (_, i) => order(from - i)), next_cursor });

const card = (status, can_approve, can_record_delivery) =>
  ok({
    po_ref: "PO-1003",
    created_date: "2026-12-05",
    supplier: "Clean Chem Industries",
    supplier_email: "orders@cleanchem.example",
    lead_days: 6,
    status,
    progress: PROGRESS[status],
    reason: null,
    total: 70000,
    lines: [
      { sku: "FLOOR-5L", product: "Floor Cleaner 5L", quantity: 100, unit_cost: 460 },
      { sku: "DISH-5L", product: "Dishwash Liquid 5L", quantity: 50, unit_cost: 540 },
    ],
    can_approve,
    can_record_delivery,
  });

function saved({ supplier, items }) {
  const lines = items.map((i) => {
    const p = products.find((p) => p.sku === i.product);
    return { product: p.name, quantity: i.quantity, unit_cost: p.unit_cost };
  });
  return ok({
    po_ref: "PO-1051",
    created_date: new Date().toISOString().slice(0, 10),
    supplier: suppliers.find((s) => s.email === supplier).name,
    status: "pending_approval",
    items: lines,
    total: lines.reduce((total, l) => total + l.quantity * l.unit_cost, 0),
  });
}

const dashboard = ok({
  currency: "PKR",
  totals: { products: 17, units: 1180, stock_value: 612400, low: 5, out_of_stock: 1, open_orders: 2, open_value: 133000 },
  low_products: stockRows.filter((r) => r.status === "low").slice(0, 5),
  by_category: [
    { label: "Paper", products: 3, units: 250, value: 190000, low: 0 },
    { label: "Packaging", products: 3, units: 60, value: 71000, low: 1 },
    { label: "Writing", products: 4, units: 180, value: 52000, low: 3 },
    { label: "Desk", products: 4, units: 220, value: 96000, low: 1 },
    { label: "Cleaning", products: 3, units: 120, value: 203400, low: 0 },
  ],
  by_supplier: [
    { label: "Karachi Paper Mills", products: 3, units: 250, value: 190000, low: 0 },
    { label: "Clean Chem Industries", products: 3, units: 120, value: 203400, low: 0 },
    { label: "Lahore Writing Co", products: 4, units: 180, value: 52000, low: 3 },
  ],
});
const draft = ok({
  draft: {
    supplier: "Lahore Writing Co",
    items: [
      { product: "Whiteboard Markers (set of 6)", quantity: 120, unit_cost: 310 },
      { product: "Blue Gel Pens (box of 12)", quantity: 100, unit_cost: 320 },
    ],
    estimated_total: 69200,
    awaiting_submit_retry: false,
    expires_at: "2026-12-09T14:30:00.000Z",
  },
});
const importAt = (status, saved, failed, not_written) =>
  ok({
    import: {
      import_id: "5d1c3a2e-0000-4000-8000-000000000012",
      status,
      total_rows: 40,
      saved,
      failed,
      not_written,
      refused_reason: null,
      failures: failed ? [{ reason: 'no product has the SKU "NOPE-1"', count: failed, rows: [4, 17] }] : [],
      more_failure_reasons: 0,
    },
  });
const IMPORT_STAGES = [importAt("running", 25, 1, 14), importAt("finished", 38, 2, 0)];
let imported = 0;
// What the last button on the order card did, for the card shown after it.
let after = null;

// The plan screen, for a company on one plan with this much used.
const LIMITS = { free: [300, 30, 10, 200], pro: [5000, 500, 200, 5000], team: [25000, 2500, 1000, 50000] };
const TITLES = ["Tool Calls", "Searches", "Purchase Orders", "Imported Rows"];
const NAMES = { free: ["Free", 0], pro: ["Pro", 29], team: ["Team", 99] };
const planAt = (id, used, notices = []) =>
  ok({
    plan: { id, name: NAMES[id][0], price: NAMES[id][1] },
    month: "2026-12",
    resets_at: "2027-01-01T00:00:00.000Z",
    is_admin: true,
    can_upgrade: true,
    meters: TITLES.map((label, i) => ({ meter: label, label, used: used[i], limit: LIMITS[id][i] })),
    notices,
    plans: Object.keys(LIMITS).map((p) => ({ id: p, name: NAMES[p][0], price: NAMES[p][1], limits: TITLES.map((label, i) => ({ label, limit: LIMITS[p][i] })) })),
  });

const CASES = {
  dashboard: ["dashboard", {}, dashboard],
  stock: ["stock", {}, stock],
  orders: ["purchase-orders", {}, page(1050, 5, "next")],
  card: ["po-card", { po_ref: "PO-1003" }, card("pending_approval", true, false)],
  cardsent: ["po-card", { po_ref: "PO-1003" }, card("sent", false, true)],
  draft: ["draft", {}, draft],
  import: ["import-status", {}, importAt("running", 10, 0, 30)],
  stalled: ["import-status", {}, importAt("stalled", 12, 1, 27)],
  form: ["reorder-form", { supplier: "lahore", items: [{ product: "WB-MARK-6", quantity: 120 }] }, ok({ suppliers, products, cut: false })],
  plan: ["plan", {}, planAt("free", [275, 30, 9, 0], [
    { meter: "Tool Calls", level: "low", text: "Only 25 tool calls left this month. Pro includes 5,000 tool calls a month." },
    { meter: "Searches", level: "out", text: "Searches are used up until January 1. Pro includes 500 searches a month." },
  ])],
  paid: ["plan", {}, planAt("pro", [1830, 122, 199, 900], [
    { meter: "Purchase Orders", level: "low", text: "Only 1 purchase order left this month. Team includes 1,000 purchase orders a month." },
  ])],
  error: ["purchase-orders", {}, { isError: true, content: [{ type: "text", text: "Could not list the purchase orders just now. Wait a few seconds, then try again." }] }],
};
const [file, input, result] = CASES[screen] ?? CASES.dashboard;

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
  if (name === "list_purchase_orders") return args.cursor ? page(1045, 3, null) : page(1050, 5, null);
  if (name === "get_import_status") return IMPORT_STAGES[Math.min(imported++, IMPORT_STAGES.length - 1)];
  // The card's buttons act at once; the card then looks the order up again.
  if (name === "approve_from_card" || name === "receive_from_card") {
    after = name === "receive_from_card" ? "received" : args.decision === "refuse" ? "refused" : "sent";
    return { content: [{ type: "text", text: `Done. ${args.po_ref} updates in a moment.` }] };
  }
  if (name === "get_purchase_order") return card(after ?? "pending_approval", false, after === "sent");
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
