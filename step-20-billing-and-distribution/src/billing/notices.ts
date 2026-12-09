// Short hints about a company's use this month, shown under each bar on the plan
// screen and in get_my_plan's text, so the screen and the chat say the same.
// Only a limit that is used up or running low gets one, and an upgrade is
// suggested only where upgrades may be offered (not in a ChatGPT listing).
import type { Usage } from "../state/company-usage";
import { LOW_SHARE, METERS, nextPlan, PLANS, type Meter } from "./plans";

export interface Notice {
  meter: Meter;
  level: "out" | "low";
  text: string;
}

const WORDS: Record<Meter, [one: string, many: string]> = {
  calls: ["tool call", "tool calls"],
  searches: ["search", "searches"],
  reportYears: ["report year", "report years"],
  importRows: ["imported row", "imported rows"],
};

const count = (n: number, meter: Meter) => `${n.toLocaleString("en-US")} ${WORDS[meter][n === 1 ? 0 : 1]}`;
const capital = (text: string) => text[0]!.toUpperCase() + text.slice(1);

/** What the next plan up offers for this meter, as a sentence, or "" on the top plan. */
export function nextPlanLine(usage: Pick<Usage, "plan">, meter: Meter): string {
  const next = nextPlan(usage.plan);
  return next ? `${PLANS[next].name} includes ${count(PLANS[next].limits[meter], meter)} a month.` : "";
}

export function noticesFor(usage: Usage, who: { offersUpgrades: boolean; isAdmin: boolean }): Notice[] {
  const limits = PLANS[usage.plan].limits;
  const reset = new Date(usage.resetsAt).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });
  const notices: Notice[] = [];
  for (const meter of METERS) {
    const left = Math.max(0, limits[meter] - usage.used[meter]);
    const out = left === 0;
    if (!out && left > limits[meter] * LOW_SHARE) continue;

    const parts = [
      out
        ? `${capital(WORDS[meter][1])} are used up until ${reset}.`
        : `Only ${count(left, meter)} left this month.`,
    ];
    const next = who.offersUpgrades ? nextPlanLine(usage, meter) : "";
    if (next) {
      parts.push(next);
      if (!who.isAdmin) parts.push("Ask a company admin to upgrade.");
    } else if (!out) {
      parts.push(`The count starts again on ${reset}.`);
    }
    notices.push({ meter, level: out ? "out" : "low", text: parts.join(" ") });
  }
  return notices;
}
