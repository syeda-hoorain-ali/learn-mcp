// The dashboard tools: one screen of headline numbers for a period, and a simple
// forecast. Both only read, and both read only the signed-in company's rows, in
// its own transaction. Neither takes a company or a user.
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { readPlaybook } from "../company/playbook";
import { readSettings } from "../company/settings";
import { customRange, MIN_MONTHS, PERIOD_NAMES, periodRange, salesDashboard, salesForecast } from "../sales/dashboard";
import type { Tenant } from "../tenant";
import { WIDGETS } from "../widgets/uris";
import { databaseError, onScreen, toolError } from "./results";
import type { SalesDatabase } from "./sales";

const READ_ONLY = { readOnlyHint: true, openWorldHint: false };
const day = (about: string) => z.iso.date().max(10).optional().describe(`${about} As YYYY-MM-DD.`);
const totals = z.object({ revenue: z.number(), orders: z.number(), units: z.number(), average_order: z.number() });
const row = z.object({ label: z.string(), revenue: z.number(), orders: z.number(), units: z.number() });
const range = z.object({ from: z.string(), to: z.string() });

const percent = (now: number, before: number) =>
  before ? `${now >= before ? "up" : "down"} ${Math.abs(Math.round(((now - before) / before) * 100))}%` : "no sales before";

export function registerDashboardTools(server: McpServer, db: SalesDatabase, { orgId }: Tenant): void {
  registerAppTool(
    server,
    "show_sales_dashboard",
    {
      title: "How sales went: dashboard for a period",
      _meta: { ui: { resourceUri: WIDGETS.dashboard } },
      description:
        'A dashboard of how the user\'s company did in a period: revenue, orders, units and average order, each against the period before, progress to the company\'s monthly targets, the months in the period, and the top five products and customers. Use it first whenever the user asks how the company did or is doing over a period ("how did we do last quarter?", "how did we do in March?", "how did sales go between 1 March and 15 May?", "are we on target this month?", "how is the year going?", "what\'s our average order this quarter?"), or for a dashboard, an overview, a period\'s total or its average order. It reads the company\'s currency, financial year and targets itself, so don\'t call get_company_settings or get_sales_summary first. Quarters and years follow the company\'s financial year. Give a period, or from and to for other dates. For one grouping in detail, or a longer list, use get_sales_summary instead.',
      inputSchema: z.strictObject({
        period: z.enum(PERIOD_NAMES).optional().describe("A named period. Use this unless the user gave other dates."),
        from: day("The first day, when the user gave dates instead of a named period."),
        to: day("The last day, with from."),
      }),
      outputSchema: z.object({
        period: z.object({ name: z.string(), from: z.string(), to: z.string() }),
        previous: range,
        currency: z.string(),
        totals,
        previous_totals: totals,
        targets: z.object({ revenue: z.number().nullable(), orders: z.number().nullable() }),
        months: z.array(row),
        top_products: z.array(row),
        top_customers: z.array(row),
      }),
      annotations: READ_ONLY,
    },
    async ({ period, from, to }) => {
      if ((from === undefined) !== (to === undefined)) return toolError("Give both from and to, or a period instead.");
      if (from && to && from > to) return toolError("'from' is after 'to'. Swap them and try again.");
      if (!period && !from) period = "this_month";
      try {
        const result = await db(async (query) => {
          const settings = await readSettings(query, orgId);
          const playbook = await readPlaybook(query, orgId);
          const chosen = from && to ? customRange(from, to) : periodRange(period!, new Date(), settings.fiscal_year_start_month);
          const data = await salesDashboard(query, orgId, chosen, {
            revenue: playbook.monthly_revenue_target,
            orders: playbook.monthly_orders_target,
          });
          return { ...data, currency: settings.currency };
        });
        const { totals: now, previous_totals: before, targets } = result;
        const text = [
          onScreen("a dashboard"),
          "",
          `${result.period.name}, ${result.period.from} to ${result.period.to}, in ${result.currency}:`,
          `revenue ${now.revenue} (${percent(now.revenue, before.revenue)} on ${result.previous.from} to ${result.previous.to}), orders ${now.orders} (${percent(now.orders, before.orders)}), units ${now.units}, average order ${now.average_order}.`,
          targets.revenue === null && targets.orders === null
            ? "No monthly targets are set in the company playbook."
            : `Targets for the period: revenue ${targets.revenue ?? "not set"}, orders ${targets.orders ?? "not set"}.`,
          `Top products: ${result.top_products.map((p) => `${p.label} ${p.revenue}`).join("; ") || "none"}.`,
          `Top customers: ${result.top_customers.map((c) => `${c.label} ${c.revenue}`).join("; ") || "none"}.`,
        ].join("\n");
        return { content: [{ type: "text", text }], structuredContent: result };
      } catch (error) {
        return databaseError("build the dashboard", error, { orgId });
      }
    },
  );

  registerAppTool(
    server,
    "get_sales_forecast",
    {
      title: "Forecast sales",
      _meta: { ui: { resourceUri: WIDGETS.forecast } },
      description:
        "Estimate the user's company's revenue and orders for the coming months, from a straight-line trend through its last twelve finished months, with a likely range, shown as a chart. Use it when the user asks what to expect, for a forecast or a projection, or what next month or quarter may look like. Always call it an estimate based on the recent trend, not a promise, and mention the range. It can't see seasons or one-off orders.",
      inputSchema: z.strictObject({
        months: z
          .number()
          .int()
          .min(1)
          .max(6)
          .default(3)
          .describe("How many whole months ahead, starting next month (this month isn't finished, so it is shown apart). 3 for the next quarter."),
      }),
      outputSchema: z.object({
        currency: z.string(),
        method: z.string(),
        history: z.array(z.object({ month: z.string(), revenue: z.number(), orders: z.number() })),
        this_month: z.object({ month: z.string(), revenue_so_far: z.number(), orders_so_far: z.number(), estimate: z.number() }),
        forecast: z.array(z.object({ month: z.string(), revenue: z.number(), low: z.number(), high: z.number(), orders: z.number() })),
        total: z.object({ revenue: z.number(), low: z.number(), high: z.number(), orders: z.number() }),
      }),
      annotations: READ_ONLY,
    },
    async ({ months }) => {
      try {
        const result = await db(async (query) => {
          const settings = await readSettings(query, orgId);
          const found = await salesForecast(query, orgId, new Date(), months);
          return { found, currency: settings.currency };
        });
        const { found, currency } = result;
        if (!found || found.too_little) {
          return toolError(
            `There isn't enough sales history for a forecast: it needs at least ${MIN_MONTHS} finished months with sales, and this company has ${found?.months ?? 0}. Don't retry. Tell the user, and offer get_sales_summary by month instead.`,
          );
        }
        const { too_little: _, ...forecast } = found;
        const text = [
          onScreen("a chart"),
          "",
          `Estimate in ${currency} for ${forecast.forecast.map((m) => m.month).join(", ")}: revenue ${forecast.total.revenue} (likely ${forecast.total.low} to ${forecast.total.high}), about ${forecast.total.orders} orders.`,
          ...forecast.forecast.map((m) => `- ${m.month}: ${m.revenue} (${m.low} to ${m.high}), ${m.orders} orders`),
          `This month, ${forecast.this_month.month}, isn't finished: ${forecast.this_month.revenue_so_far} from ${forecast.this_month.orders_so_far} orders so far, against a trend of about ${forecast.this_month.estimate} for the whole month.`,
          forecast.method,
        ].join("\n");
        return { content: [{ type: "text", text }], structuredContent: { currency, ...forecast } };
      } catch (error) {
        return databaseError("make the forecast", error, { orgId });
      }
    },
  );
}
