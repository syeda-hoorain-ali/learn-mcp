// Stockroom's three plans and their monthly limits, counted per company.
// A company with no plan row is on Free. The limits follow cost: plain tool
// calls are cheap, a search by meaning uses Workers AI, and purchase orders and
// imports use the most database time and start a workflow.

export const PLAN_IDS = ["free", "pro", "team"] as const;
export type PlanId = (typeof PLAN_IDS)[number];
export type PaidPlanId = Exclude<PlanId, "free">;

/** What a company may use in one calendar month (UTC). */
export const METERS = ["calls", "searches", "purchaseOrders", "importRows"] as const;
export type Meter = (typeof METERS)[number];
export type Limits = Record<Meter, number>;

export interface Plan {
  id: PlanId;
  name: string;
  /** US dollars a month, as shown to the user. Stripe holds the real price. */
  price: number;
  limits: Limits;
  /** The Stripe price's lookup key (scripts/stripe-setup.mjs makes them). */
  lookupKey?: string;
}

export const PLANS: Record<PlanId, Plan> = {
  free: {
    id: "free",
    name: "Free",
    price: 0,
    limits: { calls: 300, searches: 30, purchaseOrders: 10, importRows: 200 },
  },
  pro: {
    id: "pro",
    name: "Pro",
    price: 29,
    limits: { calls: 5_000, searches: 500, purchaseOrders: 200, importRows: 5_000 },
    lookupKey: "stockroom_pro_monthly",
  },
  team: {
    id: "team",
    name: "Team",
    price: 99,
    limits: { calls: 25_000, searches: 2_500, purchaseOrders: 1_000, importRows: 50_000 },
    lookupKey: "stockroom_team_monthly",
  },
};

/** Words for a meter, as the user would say them. */
export const METER_NAMES: Record<Meter, string> = {
  calls: "tool calls",
  searches: "searches",
  purchaseOrders: "purchase orders",
  importRows: "imported rows",
};

/** Names for a meter on screen, in title case. */
export const METER_TITLES: Record<Meter, string> = {
  calls: "Tool Calls",
  searches: "Searches",
  purchaseOrders: "Purchase Orders",
  importRows: "Imported Rows",
};

/** The plan a Stripe price's lookup key stands for, if it is one of ours. */
export function planForLookupKey(lookupKey: string | null | undefined): PaidPlanId | null {
  if (lookupKey === PLANS.pro.lookupKey) return "pro";
  if (lookupKey === PLANS.team.lookupKey) return "team";
  return null;
}

/**
 * The plan a subscription in this Stripe status gives. Only an active (or
 * trialing) subscription pays for a plan; past_due keeps it while Stripe retries
 * the card, and anything else (canceled, unpaid, incomplete) falls back to Free.
 */
export function planForStatus(paid: PaidPlanId, status: string): PlanId {
  return ["active", "trialing", "past_due"].includes(status) ? paid : "free";
}

/** The plan one step up, or null on the top plan. */
export function nextPlan(id: PlanId): PaidPlanId | null {
  return id === "free" ? "pro" : id === "pro" ? "team" : null;
}

/** At or below this share of a limit left, the company is told it is running low. */
export const LOW_SHARE = 0.1;
