// Puts the company's plan in front of every tool. It is done where tools are
// registered, so a new tool can't forget it. The server, never the model, a
// description or a screen, decides whether a call is allowed (book lesson 17.9).
//
// Each counted call uses one tool call, and some use a second meter:
//   search_sales_policy, find_products, add_policy_document   1 search (Workers AI)
//   generate_sales_report, start_sales_report                  1 report-year per year covered
//   bulk_import_orders                                         1 imported row per row sent
//
// A call is counted before it runs and given back if it did no work (it failed,
// or it only asked the user to confirm), so refusals and questions are free.
import type { McpServer, ServerContext } from "@modelcontextprotocol/server";
import type { Amounts, Reservation, Usage } from "../state/company-usage";
import type { Confirm } from "../security/confirm";
import { toolError } from "../tools/results";
import { nextPlanLine } from "./notices";
import { METER_NAMES, PLANS, type Meter } from "./plans";

type Handler = (...args: unknown[]) => unknown;
type Register = (name: string, config: unknown, handler: Handler) => unknown;

/**
 * Never blocked or counted: a company at its limit must still be able to see its
 * plan and upgrade, take a person's access away, and follow work it already paid
 * for when it started.
 */
export const NOT_METERED = new Set([
  "list_my_companies",
  "get_my_plan",
  "upgrade_plan",
  "manage_subscription",
  "remove_member",
  "get_import_status",
  "get_report_status",
]);

const SEARCHES = new Set(["search_sales_policy", "find_products", "add_policy_document"]);
const REPORTS = new Set(["generate_sales_report", "start_sales_report"]);

/** A report over several years that uses at least this share of a month's allowance asks first. */
export const CONFIRM_SHARE = 0.25;

type Args = Record<string, unknown>;

/** What a call to this tool, with these arguments, uses. */
export function costOf(name: string, args: Args): Amounts {
  const amounts: Amounts = { calls: 1 };
  if (SEARCHES.has(name)) amounts.searches = 1;
  if (name === "generate_sales_report") {
    const from = Number(args.from_year);
    const to = Number(args.to_year ?? args.from_year);
    amounts.reportYears = Number.isFinite(to - from) ? Math.max(1, to - from + 1) : 1;
  }
  if (name === "start_sales_report") amounts.reportYears = 1;
  if (name === "bulk_import_orders" && typeof args.csv === "string") {
    // Every non-empty line after the header is one row.
    amounts.importRows = Math.max(0, args.csv.split(/\r?\n/).filter((line) => line.trim()).length - 1);
  }
  return amounts;
}

export interface Meters {
  reserve: (amounts: Amounts) => Promise<Reservation>;
  release: (amounts: Amounts, month: string) => Promise<void>;
  /** Asks the user before a costly report, with the sealed confirmation from step 16. */
  confirm: Confirm;
  /** Where to upgrade, or null where upgrades may not be offered (a ChatGPT listing). */
  upgradeHint: () => string | null;
}

/** The words for a refused call: which limit, when it resets, and what to do. */
export function limitMessage(meter: Meter, needed: number, usage: Usage, upgradeHint: string | null): string {
  const plan = PLANS[usage.plan];
  const limit = plan.limits[meter];
  const left = Math.max(0, limit - usage.used[meter]);
  const reset = usage.resetsAt.slice(0, 10);
  const what =
    needed > 1
      ? `This needs ${needed} ${METER_NAMES[meter]}, and only ${left} of the ${plan.name} plan's ${limit} a month are left.`
      : `The ${plan.name} plan's ${limit} ${METER_NAMES[meter]} a month are used up.`;
  const next = upgradeHint ? `${nextPlanLine(usage, meter)} ${upgradeHint}`.trim() : "A company admin can change the plan on Stockroom's website.";
  return `Monthly limit reached: ${what} Nothing was done. The count starts again on ${reset} (UTC). ${next} Tell the user this plainly; don't retry before then.`;
}

/** True when a result did no work, so what it reserved is given back. */
function didNoWork(result: unknown): boolean {
  const r = result as { isError?: boolean; resultType?: string; inputRequests?: unknown } | undefined;
  return Boolean(r?.isError || r?.resultType === "input_required" || r?.inputRequests);
}

/** Call before registering any tool, after the per-minute limits. */
export function meterTools(server: McpServer, meters: Meters): void {
  const register = (server.registerTool as unknown as Register).bind(server);
  const metered: Register = (name, config, handler) => {
    if (NOT_METERED.has(name)) return register(name, config, handler);
    return register(name, config, async (...callArgs) => {
      const args = (callArgs.length > 1 ? callArgs[0] : {}) as Args;
      const ctx = callArgs.at(-1) as ServerContext;
      const amounts = costOf(name, args);

      let reservation: Reservation;
      try {
        reservation = await meters.reserve(amounts);
      } catch (error) {
        // Without a count, nothing runs.
        console.error("Could not check the plan:", (error as Error).name);
        return toolError("Could not check the company's plan just now, so nothing was done. Try again shortly.");
      }
      if (!reservation.allowed) {
        return toolError(limitMessage(reservation.meter, reservation.needed, reservation.usage, meters.upgradeHint()));
      }
      const { usage } = reservation;
      const giveBack = () => meters.release(amounts, usage.month).catch(() => {});

      // A report that uses a large share of the month asks first, saying how much.
      const years = amounts.reportYears ?? 0;
      const limit = PLANS[usage.plan].limits.reportYears;
      // A one-year report is the everyday case, so it never asks.
      if (REPORTS.has(name) && years > 1 && years >= limit * CONFIRM_SHARE) {
        const { confirmation_token, typed_confirmation, ...rest } = args;
        const before = usage.used.reportYears - years;
        const gate = await meters.confirm(
          ctx,
          {
            tool: name,
            args: rest,
            summary: `This report covers ${years} ${years === 1 ? "year" : "years"}, so it uses ${years} of the company's ${limit} report-years this month on the ${PLANS[usage.plan].name} plan (${before} used so far, ${limit - before - years} left after it).`,
            word: "report",
          },
          {
            confirmation_token: typeof confirmation_token === "string" ? confirmation_token : undefined,
            typed_confirmation: typeof typed_confirmation === "string" ? typed_confirmation : undefined,
          },
        );
        if (!gate.go) {
          await giveBack();
          return gate.result;
        }
      }

      let result: unknown;
      try {
        result = await handler(...callArgs);
      } catch (error) {
        await giveBack();
        throw error;
      }
      if (didNoWork(result)) await giveBack();
      return result;
    });
  };
  server.registerTool = metered as unknown as McpServer["registerTool"];
}
