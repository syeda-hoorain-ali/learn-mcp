// Plans, Checkout sessions and Stripe events in Neon. They live in the shared
// database for every company, as public.tenants does: a plan is about the
// company's account with Stockroom, so the webhook always knows where to look.
import type Stripe from "stripe";
import { forTenant, withDatabase, type Query } from "../db";
import type { Tenant } from "../tenant";
import { planForLookupKey, planForStatus, PLAN_IDS, type PaidPlanId, type PlanId } from "./plans";

/** Runs queries in the shared database, inside this company's transaction. */
export type BillingDatabase = <Result>(run: (query: Query) => Promise<Result>) => Promise<Result>;

export function billingDatabase(env: Env, tenant: Pick<Tenant, "orgId">): BillingDatabase {
  return (run) => forTenant(env.HYPERDRIVE.connectionString, tenant, run);
}

export interface CompanyPlan {
  plan: PlanId;
  status: string;
  /** Stripe's ids, once the company has paid: the portal needs them. */
  customer: string | null;
  subscription: string | null;
}

/** The company's plan; Free when it has never paid. Call inside its transaction. */
export async function readPlan(query: Query): Promise<CompanyPlan> {
  const [row] = await query(
    "SELECT plan, status, stripe_customer, stripe_subscription FROM public.company_plans LIMIT 1",
  );
  const plan = PLAN_IDS.find((id) => id === row?.plan) ?? "free";
  const text = (value: unknown) => (typeof value === "string" && value ? value : null);
  return {
    plan,
    status: row ? String(row.status) : "none",
    customer: text(row?.stripe_customer),
    subscription: text(row?.stripe_subscription),
  };
}

/** Records a Checkout session against the company that asked for it. */
export async function recordCheckout(
  query: Query,
  tenant: Pick<Tenant, "orgId" | "userId">,
  sessionId: string,
  plan: PaidPlanId,
): Promise<void> {
  await query(
    "INSERT INTO public.billing_checkouts (session_id, org_id, plan, requested_by) VALUES ($1, $2, $3, $4)",
    [sessionId, tenant.orgId, plan, tenant.userId],
  );
}

type Lookup = "billing_company_for_session" | "billing_company_for_subscription";

/** How the webhook reaches the shared database. The tests hand in their own. */
export interface BillingAccess {
  /** Runs one of the narrow lookups, with no company set. */
  lookup: (fn: Lookup, id: string) => Promise<string | null>;
  /** Runs queries inside one company's transaction. */
  inCompany: <Result>(orgId: string, run: (query: Query) => Promise<Result>) => Promise<Result>;
}

/** The real access, through Hyperdrive. */
export function billingAccess(connectionString: string): BillingAccess {
  return {
    // No company is set yet, so only the two narrow functions can see a row.
    lookup: (fn, id) =>
      withDatabase(connectionString, async (query) => {
        const [row] = await query(`SELECT public.${fn}($1) AS org_id`, [id]);
        return row?.org_id ? String(row.org_id) : null;
      }),
    inCompany: (orgId, run) => forTenant(connectionString, { orgId }, run),
  };
}

/** What the webhook did with an event, for the logs and the tests. */
export type Outcome =
  | { result: "applied"; orgId: string; plan: PlanId }
  | { result: "duplicate" | "stale"; orgId: string }
  | { result: "ignored"; reason: string };

/** What an event asks for, before we know it is new and not out of date. */
interface Change {
  orgId: string;
  plan: PlanId | "from-checkout";
  status: string;
  customer: string | null;
  subscription: string | null;
}

const idOf = (value: string | { id: string } | null): string | null =>
  value === null ? null : typeof value === "string" ? value : value.id;

/**
 * Applies one verified Stripe event to the company it belongs to. The company is
 * found only through the narrow lookups, from the ids we stored ourselves, never
 * from the event's metadata. Each event changes the plan at most once, and an
 * event older than the last change applied is ignored.
 */
export async function applyStripeEvent(access: BillingAccess, event: Stripe.Event): Promise<Outcome> {
  const change = await changeFor(access, event);
  if ("reason" in change) return { result: "ignored", reason: change.reason };
  const created = new Date(event.created * 1000);

  return access.inCompany(change.orgId, async (query) => {
    // Seen before: Stripe delivers at least once, so a repeat does nothing.
    const fresh = await query(
      "INSERT INTO public.stripe_events (event_id, org_id, type) VALUES ($1, $2, $3) ON CONFLICT (event_id) DO NOTHING RETURNING event_id",
      [event.id, change.orgId, event.type],
    );
    if (!fresh.length) return { result: "duplicate", orgId: change.orgId };

    // Locked, so two events for one company are applied one after the other.
    const [current] = await query("SELECT changed_at FROM public.company_plans FOR UPDATE");
    if (current && new Date(String(current.changed_at)) > created) return { result: "stale", orgId: change.orgId };

    let plan = change.plan;
    if (plan === "from-checkout") {
      // The plan this company asked for when the server made the session.
      const [checkout] = await query("SELECT plan FROM public.billing_checkouts WHERE session_id = $1", [
        (event.data.object as Stripe.Checkout.Session).id,
      ]);
      plan = PLAN_IDS.find((id) => id === checkout?.plan) ?? "free";
    }
    await query(
      `INSERT INTO public.company_plans (org_id, plan, status, stripe_customer, stripe_subscription, changed_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (org_id) DO UPDATE SET plan = EXCLUDED.plan, status = EXCLUDED.status,
         stripe_customer = coalesce(EXCLUDED.stripe_customer, company_plans.stripe_customer),
         stripe_subscription = coalesce(EXCLUDED.stripe_subscription, company_plans.stripe_subscription),
         changed_at = EXCLUDED.changed_at, updated_at = now()`,
      [change.orgId, plan, change.status, change.customer, change.subscription, created],
    );
    return { result: "applied", orgId: change.orgId, plan };
  });
}

/** Works out which company an event is for, and what it changes. */
async function changeFor({ lookup }: BillingAccess, event: Stripe.Event): Promise<Change | { reason: string }> {
  if (event.type === "checkout.session.completed") {
    const session = event.data.object;
    if (session.mode !== "subscription") return { reason: "not a subscription checkout" };
    const orgId = await lookup("billing_company_for_session", session.id);
    if (!orgId) return { reason: "a Checkout session this server didn't make" };
    return {
      orgId,
      plan: "from-checkout",
      status: "active",
      customer: idOf(session.customer),
      subscription: idOf(session.subscription),
    };
  }

  if (event.type === "customer.subscription.updated" || event.type === "customer.subscription.deleted") {
    const subscription = event.data.object;
    const orgId = await lookup("billing_company_for_subscription", subscription.id);
    if (!orgId) return { reason: "a subscription no company has" };
    const paid = planForLookupKey(subscription.items.data[0]?.price.lookup_key);
    if (!paid) return { reason: "a price that isn't one of our plans" };
    const ended = event.type === "customer.subscription.deleted";
    return {
      orgId,
      plan: ended ? "free" : planForStatus(paid, subscription.status),
      status: ended ? "canceled" : subscription.status,
      customer: idOf(subscription.customer),
      subscription: subscription.id,
    };
  }

  return { reason: `an event this server doesn't use (${event.type})` };
}

/** The company's plan as Neon has it, with when Stripe changed it, for the copy in its usage object. */
export async function planRecord(access: BillingAccess, orgId: string): Promise<{ plan: PlanId; changedAt: string } | null> {
  const [row] = await access.inCompany(orgId, (query) => query("SELECT plan, changed_at FROM public.company_plans"));
  if (!row) return null;
  const plan = PLAN_IDS.find((id) => id === row.plan) ?? "free";
  return { plan, changedAt: new Date(String(row.changed_at)).toISOString() };
}
