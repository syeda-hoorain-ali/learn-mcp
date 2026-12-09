// Step 20: the Stripe webhook can't be tricked. Runs the real migrations on a
// Postgres in memory, as the connector role the Worker uses, so row-level
// security and the narrow lookups are tested as they are on Neon.
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import type Stripe from "stripe";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyStripeEvent, readPlan, type BillingAccess } from "../../src/billing/store";
import { inCompany, type Query } from "../../src/db";
import { applyMigrations } from "../../scripts/lib/migrate";
import { MIGRATIONS, runnerFor } from "./database";

const db = new PGlite({ extensions: { vector } });
const query: Query = async (sql, values) => (await db.query<Record<string, unknown>>(sql, values)).rows;

/** Runs something as the connector role, as the Worker does. */
async function asConnector<Result>(run: () => Promise<Result>): Promise<Result> {
  await db.exec("SET ROLE app_connector");
  try {
    return await run();
  } finally {
    await db.exec("RESET ROLE");
  }
}

const access: BillingAccess = {
  lookup: (fn, id) =>
    asConnector(async () => {
      const [row] = await query(`SELECT public.${fn}($1) AS org_id`, [id]);
      return row?.org_id ? String(row.org_id) : null;
    }),
  inCompany: (orgId, run) => asConnector(() => inCompany(query, orgId, run)),
};

const planOf = (orgId: string) => asConnector(() => inCompany(query, orgId, readPlan));

// Each test's events get fresh ids, and times that only move forward.
let clock = 1_800_000_000;
let next = 0;
const id = (prefix: string) => `${prefix}_${Date.now()}${++next}`;

function checkoutCompleted(sessionId: string, extra: Partial<Stripe.Checkout.Session> = {}): Stripe.Event {
  return {
    id: id("evt"),
    type: "checkout.session.completed",
    created: ++clock,
    data: {
      object: { id: sessionId, mode: "subscription", customer: "cus_a", subscription: id("sub"), ...extra },
    },
  } as unknown as Stripe.Event;
}

function subscriptionEvent(
  type: "customer.subscription.updated" | "customer.subscription.deleted",
  subscriptionId: string,
  { status = "active", lookupKey = "stockroom_team_monthly", created = ++clock } = {},
): Stripe.Event {
  return {
    id: id("evt"),
    type,
    created,
    data: {
      object: {
        id: subscriptionId,
        status,
        customer: "cus_a",
        items: { data: [{ price: { lookup_key: lookupKey } }] },
      },
    },
  } as unknown as Stripe.Event;
}

/** A Checkout session the server recorded for a company, as upgrade_plan does. */
async function recordedSession(orgId: string, plan: "pro" | "team" = "pro"): Promise<string> {
  const sessionId = `cs_test_a${Date.now()}${++next}`;
  await asConnector(() =>
    inCompany(query, orgId, (q) =>
      q("INSERT INTO public.billing_checkouts (session_id, org_id, plan, requested_by) VALUES ($1, $2, $3, 'admin')", [
        sessionId,
        orgId,
        plan,
      ]),
    ),
  );
  return sessionId;
}

beforeAll(async () => {
  await applyMigrations(runnerFor(db), MIGRATIONS);
});
afterAll(() => db.close());
beforeEach(async () => {
  await db.exec("DELETE FROM public.company_plans; DELETE FROM public.billing_checkouts; DELETE FROM public.stripe_events;");
});

describe("the Stripe webhook", () => {
  it("upgrades the company that made the Checkout session", async () => {
    const session = await recordedSession("company-a", "pro");
    const outcome = await applyStripeEvent(access, checkoutCompleted(session));
    expect(outcome).toEqual({ result: "applied", orgId: "company-a", plan: "pro" });
    expect(await planOf("company-a")).toMatchObject({ plan: "pro", status: "active" });
    // The portal needs Stripe's ids, so they are kept for the company that paid.
    expect((await planOf("company-a")).subscription).toMatch(/^sub_/);
    expect(await planOf("company-b")).toMatchObject({ plan: "free", status: "none" });
  });

  it("can't change company B's plan with a session recorded for company A, even when its metadata names B", async () => {
    const session = await recordedSession("company-a", "pro");
    const event = checkoutCompleted(session, { metadata: { org_id: "company-b" }, client_reference_id: "company-b" });
    const outcome = await applyStripeEvent(access, event);
    expect(outcome).toMatchObject({ result: "applied", orgId: "company-a" });
    expect((await planOf("company-b")).plan).toBe("free");
  });

  it("ignores a Checkout session the server never made", async () => {
    const outcome = await applyStripeEvent(access, checkoutCompleted("cs_test_madeup", { metadata: { org_id: "company-b" } }));
    expect(outcome).toEqual({ result: "ignored", reason: "a Checkout session this server didn't make" });
    expect((await planOf("company-b")).plan).toBe("free");
  });

  it("changes the plan once when the same event is delivered twice", async () => {
    const session = await recordedSession("company-a", "pro");
    const event = checkoutCompleted(session);
    expect((await applyStripeEvent(access, event)).result).toBe("applied");
    // Between the two deliveries, a newer event moves the company to Team.
    const subscription = (event.data.object as Stripe.Checkout.Session).subscription as string;
    await applyStripeEvent(access, subscriptionEvent("customer.subscription.updated", subscription));
    // The repeat of the first event must not put it back on Pro.
    expect(await applyStripeEvent(access, event)).toEqual({ result: "duplicate", orgId: "company-a" });
    expect((await planOf("company-a")).plan).toBe("team");
    const [events] = await asConnector(() =>
      inCompany(query, "company-a", (q) => q("SELECT count(*)::int AS n FROM public.stripe_events")),
    );
    expect(events!.n).toBe(2);
  });

  it("ignores an older event that arrives after a newer one", async () => {
    const session = await recordedSession("company-a", "pro");
    const completed = checkoutCompleted(session);
    await applyStripeEvent(access, completed);
    const subscription = (completed.data.object as Stripe.Checkout.Session).subscription as string;
    const older = subscriptionEvent("customer.subscription.updated", subscription, { lookupKey: "stockroom_team_monthly", created: clock + 5 });
    const newer = subscriptionEvent("customer.subscription.deleted", subscription, { status: "canceled", created: clock + 10 });
    expect(await applyStripeEvent(access, newer)).toMatchObject({ result: "applied", plan: "free" });
    // The upgrade was sent first but arrives last: it must not undo the cancellation.
    expect(await applyStripeEvent(access, older)).toEqual({ result: "stale", orgId: "company-a" });
    expect(await planOf("company-a")).toMatchObject({ plan: "free", status: "canceled" });
  });

  it("drops to Free when a subscription stops being paid", async () => {
    const session = await recordedSession("company-a", "team");
    const completed = checkoutCompleted(session);
    await applyStripeEvent(access, completed);
    const subscription = (completed.data.object as Stripe.Checkout.Session).subscription as string;
    await applyStripeEvent(access, subscriptionEvent("customer.subscription.updated", subscription, { status: "unpaid" }));
    expect(await planOf("company-a")).toMatchObject({ plan: "free", status: "unpaid" });
  });

  it("ignores a subscription no company has, and a price that isn't ours", async () => {
    expect(await applyStripeEvent(access, subscriptionEvent("customer.subscription.updated", "sub_nobody"))).toEqual({
      result: "ignored",
      reason: "a subscription no company has",
    });
    const session = await recordedSession("company-a");
    const completed = checkoutCompleted(session);
    await applyStripeEvent(access, completed);
    const subscription = (completed.data.object as Stripe.Checkout.Session).subscription as string;
    const foreign = subscriptionEvent("customer.subscription.updated", subscription, { lookupKey: "someone_elses_price" });
    expect((await applyStripeEvent(access, foreign)).result).toBe("ignored");
    expect((await planOf("company-a")).plan).toBe("pro");
  });
});

describe("the narrow lookups", () => {
  it("return only the company, and nothing else is visible without one", async () => {
    const session = await recordedSession("company-a");
    expect(await access.lookup("billing_company_for_session", session)).toBe("company-a");
    expect(await access.lookup("billing_company_for_session", "cs_test_other")).toBeNull();
    // With no company set, the connector sees no billing rows at all.
    const rows = await asConnector(() => query("SELECT * FROM public.billing_checkouts"));
    expect(rows).toEqual([]);
  });

  it("can't be used to read another company's plan, and the connector can't move a plan to another company", async () => {
    const session = await recordedSession("company-a");
    await applyStripeEvent(access, checkoutCompleted(session));
    const attempt = asConnector(() =>
      inCompany(query, "company-a", (q) => q("UPDATE public.company_plans SET org_id = 'company-b'")),
    );
    await expect(attempt).rejects.toThrow(/permission denied/);
    const seen = await asConnector(() => inCompany(query, "company-b", (q) => q("SELECT * FROM public.company_plans")));
    expect(seen).toEqual([]);
  });
});
