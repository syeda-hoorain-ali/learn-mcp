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
  forecast: "Forecast",
  orders: "Orders table",
  chart: "Sales chart",
  form: "Order form",
  report: "Report progress",
  draft: "Draft order",
  import: "Import",
  plan: "Plan",
  paid: "Paid plan",
  stalled: "Stalled import",
  cancelled: "Cancelled report",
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

// A report as get_report_status answers it, at one point of its run.
function report(status, current_step, reason = null) {
  const totals = { orders: 133, units: 3337, revenue: 2925500 };
  const months = ["01", "02", "03", "04"].map((m, i) => ({ month: `2026-${m}`, orders: 30 + i, revenue: 640000 + i * 61000 }));
  const ready = status === "awaiting_approval" || status === "published";
  return ok({
    report: {
      run_id: "0f7c1f0e-0000-4000-8000-000000000014",
      year: 2026,
      to_year: null,
      status,
      current_step,
      reason,
      started_by_you: true,
      summary: ready
        ? {
            year: 2026,
            ...totals,
            months,
            top_products: products.map((p, i) => ({ product: p.name, units: 900 - i * 200, revenue: 1200000 - i * 350000 })),
            top_customers: customers.map((c, i) => ({ customer: c.name, orders: 60 - i * 12, revenue: 1300000 - i * 380000 })),
          }
        : null,
    },
  });
}
// The dashboard for one period, as show_sales_dashboard answers it.
const PERIOD_NAMES = { this_month: "This month", last_month: "Last month", this_quarter: "This quarter", last_quarter: "Last quarter", this_year: "This year", last_year: "Last year" };
function dashboard(period = "last_quarter") {
  const months = ["2026-07", "2026-08", "2026-09"].map((label, i) => ({ label, revenue: 820000 + i * 64000, orders: 11 + i, units: 260 + i * 30 }));
  const top = (names) => names.map((label, i) => ({ label, revenue: 900000 - i * 170000, orders: 14 - i * 2, units: 300 - i * 50 }));
  const sum = (key) => months.reduce((t, m) => t + m[key], 0);
  const totals = { revenue: sum("revenue"), orders: sum("orders"), units: sum("units") };
  return ok({
    period: { name: PERIOD_NAMES[period], from: "2026-07-01", to: "2026-09-30" },
    previous: { from: "2026-04-01", to: "2026-06-30" },
    currency: "PKR",
    totals: { ...totals, average_order: Math.round(totals.revenue / totals.orders) },
    previous_totals: { revenue: 2310000, orders: 38, units: 905, average_order: 60789 },
    targets: { revenue: 2700000, orders: null },
    months,
    top_products: top(["Cold Chain Box", "A4 Paper Ream", "Bubble Wrap Roll", "Label Printer", "Stapler"]),
    top_customers: top(["Corner Shop", "Sunrise Mart", "Hill View Store", "Northern Traders", "City Pharmacy"]),
  });
}
const forecast = ok({
  currency: "PKR",
  method: "A straight-line trend through the last 12 finished months, December 2025 to November 2026. The range is how far those months were from the line. It can't see seasons or one-off orders.",
  history: ["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"].map((month, i) => ({ month, revenue: 760000 + i * 42000 + (i % 2) * 50000, orders: 11 + i })),
  forecast: ["2026-12", "2027-01", "2027-02"].map((month, i) => ({ month, revenue: 1040000 + i * 30000, low: 900000 + i * 25000, high: 1180000 + i * 35000, orders: 16 + i })),
  total: { revenue: 3210000, low: 2775000, high: 3645000, orders: 51 },
});
const draft = ok({
  draft: {
    customer: "Corner Shop",
    items: [
      { product: "A4 Paper Ream", quantity: 10, unit_price: 950 },
      { product: "Stapler", quantity: 3, unit_price: 650 },
    ],
    estimated_total: 11450,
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
      failures: failed ? [{ reason: "No customer matches that name or email", count: failed, rows: [4, 17] }] : [],
      more_failure_reasons: 0,
    },
  });
const IMPORT_STAGES = [importAt("running", 25, 1, 14), importAt("finished", 38, 2, 0)];
let imported = 0;

// Each check moves the pretend run on.
const STAGES = [
  report("running", "Read 100 orders"),
  report("awaiting_approval", "Waiting for a company admin to approve it"),
  report("published", "Published"),
];
let checked = 0;

// The plan screen, for a company on one plan with this much used.
const LIMITS = { free: [300, 30, 2, 200], pro: [5000, 500, 20, 5000], team: [25000, 2500, 100, 50000] };
const TITLES = ["Tool Calls", "Searches", "Report Years", "Imported Rows"];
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
  dashboard: ["dashboard", { period: "last_quarter" }, dashboard()],
  forecast: ["forecast", { months: 3 }, forecast],
  orders: ["orders", {}, ok({ ...page(1050, 5, "next").structuredContent, large_order: 5000 })],
  draft: ["draft", {}, draft],
  import: ["import-status", {}, importAt("running", 10, 0, 30)],
  stalled: ["import-status", {}, importAt("stalled", 12, 1, 27)],
  chart: ["sales-chart", { group_by: "month" }, summary("month")],
  form: ["order-form", { customer: "corner", items: [{ product: "stapler", quantity: 3 }] }, ok({ customers, products, cut: false })],
  report: ["report-status", { from_year: 2026 }, ok({ run_id: "0f7c1f0e-0000-4000-8000-000000000014", year: 2026, to_year: null })],
  plan: ["plan", {}, planAt("free", [275, 30, 1, 0], [
    { meter: "Tool Calls", level: "low", text: "Only 25 tool calls left this month. Pro includes 5,000 tool calls a month." },
    { meter: "Searches", level: "out", text: "Searches are used up until January 1. Pro includes 500 searches a month." },
  ])],
  paid: ["plan", {}, planAt("pro", [1830, 122, 19, 900], [
    { meter: "Report Years", level: "low", text: "Only 1 report year left this month. Team includes 100 report years a month." },
  ])],
  cancelled: ["report-status", {}, report("cancelled", "Ended without being published", "Cancelled at the user's request. Nothing was published.")],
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
  if (name === "show_sales_dashboard") return dashboard(args.period);
  if (name === "get_import_status") return IMPORT_STAGES[Math.min(imported++, IMPORT_STAGES.length - 1)];
  if (name === "get_report_status") return STAGES[Math.min(checked++, STAGES.length - 1)];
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
