// Step 20, in the Worker: only an admin can start a payment, and the webhook
// reads nothing that Stripe didn't sign. db/test/billing.test.ts runs the
// webhook's database work (wrong company, repeats, late events) on Postgres.
import Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { callTool } from "./client";
import { calls, database, useFakeDatabase } from "./fake-database";
import { addMember, call, connect, signUp } from "./oauth";
import { env } from "cloudflare:workers";
import { offersUpgrades } from "../src/billing/listing";
import { limitMessage } from "../src/billing/meter";
import { noticesFor } from "../src/billing/notices";
import { PLANS, type PlanId } from "../src/billing/plans";
import { CompanyUsage } from "../src/state/company-usage";
import { tenantObjectName } from "../src/tenancy/names";
import type { McpServer } from "@modelcontextprotocol/server";
import type { Tenant } from "../src/tenant";

const SECRET = "whsec_test_only_signing_secret_0000";

beforeEach(() => useFakeDatabase());
afterEach(() => vi.restoreAllMocks());

/** Counts every request to Stripe, so a test can prove none was made. */
function watchStripe() {
  const real = globalThis.fetch;
  const seen: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.includes("stripe.com")) seen.push(url);
    return real(input, init);
  });
  return seen;
}

describe("upgrade_plan", () => {
  it("refuses a member who isn't an owner or admin, before anything reaches Stripe", async () => {
    const boss = await signUp("boss");
    const { claims } = await connect(boss);
    const worker = await signUp("worker");
    await addMember(worker.userId, String(claims.org_id), "member");
    const { token, claims: joined } = await connect(worker, String(claims.org_id));
    expect(joined.org_id).toBe(claims.org_id);
    const stripe = watchStripe();

    const result = await callTool("upgrade_plan", { plan: "pro" }, token);

    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("403 Forbidden: only a company admin can change the company's plan");
    expect(stripe).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("takes no company or user from the model", async () => {
    const { token } = await connect(await signUp("boss"));
    const result = await callTool("upgrade_plan", { plan: "pro", org_id: "someone-else" }, token);
    expect(result.isError).toBe(true);
  });
});

describe("the Stripe webhook", () => {
  const post = (body: string, headers: Record<string, string> = {}) =>
    call("/stripe/webhook", { method: "POST", body, headers: { "content-type": "application/json", ...headers } });
  const event = JSON.stringify({ id: "evt_test1", type: "customer.created", created: 1_800_000_000, data: { object: {} } });

  it("reads nothing without Stripe's signature", async () => {
    const response = await post(event);
    expect(response.status).toBe(400);
    expect(calls).toEqual([]);
  });

  it("reads nothing signed with another secret", async () => {
    const header = await Stripe.webhooks.generateTestHeaderStringAsync({ payload: event, secret: "whsec_someone_else" });
    const response = await post(event, { "stripe-signature": header });
    expect(response.status).toBe(400);
    expect(calls).toEqual([]);
  });

  it("reads nothing whose body was changed after signing", async () => {
    const header = await Stripe.webhooks.generateTestHeaderStringAsync({ payload: event, secret: SECRET });
    const changed = event.replace("customer.created", "checkout.session.completed");
    expect((await post(changed, { "stripe-signature": header })).status).toBe(400);
    expect(calls).toEqual([]);
  });

  it("accepts a signed event and ignores types it doesn't use, without touching the database", async () => {
    const header = await Stripe.webhooks.generateTestHeaderStringAsync({ payload: event, secret: SECRET });
    const response = await post(event, { "stripe-signature": header });
    expect(response.status).toBe(200);
    expect(calls).toEqual([]);
  });

  it("answers only POST", async () => {
    expect((await call("/stripe/webhook")).status).toBe(405);
  });
});

describe("the monthly limits", () => {
  // test/setup.ts puts every company on Team; these tests use the stored plan.
  const stored = () => vi.spyOn(CompanyUsage.prototype as unknown as { plan: () => PlanId }, "plan").mockRestore();
  const usageOf = (orgId: string) => env.COMPANY_USAGE.getByName(tenantObjectName.forCompany({ orgId }));
  const fresh = async (name: string) => {
    const { token, claims } = await connect(await signUp(name));
    return { token, orgId: String(claims.org_id) };
  };
  beforeEach(stored);

  it("lets 20 calls at once use only what is left, never more", async () => {
    const { token, orgId } = await fresh("busy");
    expect((await usageOf(orgId).reserve({ calls: PLANS.free.limits.calls - 3 })).allowed).toBe(true);

    const results = await Promise.all(Array.from({ length: 20 }, () => callTool("describe_schema", {}, token)));

    const refused = results.filter((r) => r.isError && r.content[0]!.text.startsWith("Monthly limit reached"));
    expect(refused).toHaveLength(17);
    expect((await usageOf(orgId).usage()).used.calls).toBe(PLANS.free.limits.calls);
  });

  it("refuses with a message that says which limit, when it resets and how to upgrade", async () => {
    const { token, orgId } = await fresh("spent");
    await usageOf(orgId).reserve({ searches: PLANS.free.limits.searches });

    const result = await callTool("find_products", { query: "stapler" }, token);

    expect(result.isError).toBe(true);
    const text = result.content[0]!.text;
    expect(text).toContain(`The Free plan's ${PLANS.free.limits.searches} searches a month are used up`);
    expect(text).toMatch(/Limits reset on \d{4}-\d{2}-01 \(UTC\)/);
    expect(text).toContain("upgrade_plan");
    // A refused call isn't counted.
    expect((await usageOf(orgId).usage()).used.calls).toBe(0);
  });

  it("still shows the plan, and still lets an admin upgrade, at the limit", async () => {
    const { token, orgId } = await fresh("full");
    await usageOf(orgId).reserve({ calls: PLANS.free.limits.calls });

    const plan = await callTool("get_my_plan", {}, token);

    expect(plan.isError).toBeFalsy();
    expect(plan.structuredContent.plan.id).toBe("free");
    expect(plan.structuredContent.meters).toContainEqual({ meter: "calls", label: "Tool Calls", used: 300, limit: 300 });
    expect(plan.structuredContent.is_admin).toBe(true);
  });

  it("counts per company: one company's use never touches another's", async () => {
    const a = await fresh("company-a");
    const b = await fresh("company-b");
    await usageOf(a.orgId).reserve({ calls: PLANS.free.limits.calls });

    const result = await callTool("describe_schema", {}, b.token);

    expect(result.isError).toBeFalsy();
    expect((await usageOf(b.orgId).usage()).used.calls).toBe(1);
  });

  it("keeps the newer plan when an older change arrives late", async () => {
    const { orgId } = await fresh("late");
    await usageOf(orgId).setPlan("team", "2026-12-02T00:00:00.000Z");
    await usageOf(orgId).setPlan("pro", "2026-12-01T00:00:00.000Z");
    expect((await usageOf(orgId).usage()).plan).toBe("team");
  });

  it("starts each month from nothing", async () => {
    const { orgId } = await fresh("monthly");
    await usageOf(orgId).reserve({ calls: 5 }, new Date("2026-11-30T23:59:00Z"));
    const december = await usageOf(orgId).usage(new Date("2026-12-01T00:00:00Z"));
    expect(december.used.calls).toBe(0);
    expect(december.resetsAt).toBe("2027-01-01T00:00:00.000Z");
  });
});

describe("a ChatGPT listing", () => {
  it("offers no upgrade in ChatGPT, and does elsewhere", () => {
    expect(offersUpgrades({ id: "https://chatgpt.com/oauth/client-metadata.json" })).toBe(false);
    expect(offersUpgrades({ id: "https://platform.openai.com/x.json" })).toBe(false);
    expect(offersUpgrades({ id: "https://claude.ai/oauth/mcp-oauth-client-metadata" })).toBe(true);
    expect(offersUpgrades({ id: "https://notchatgpt.com/x" })).toBe(true);
  });

  it("names no price or link in its limit message", () => {
    const usage = { plan: "free" as const, month: "2026-12", used: { calls: 300, searches: 0, purchaseOrders: 0, importRows: 0 }, resetsAt: "2027-01-01T00:00:00.000Z" };
    const text = limitMessage("calls", 1, usage, null);
    expect(text).not.toMatch(/upgrade_plan|\$|https?:/);
    expect(text).toContain("Stockroom's website");
  });
});

describe("changing or cancelling a paid plan", () => {
  const paying = { plan: "pro", status: "active", stripe_customer: "cus_test1", stripe_subscription: "sub_test1" };

  /** Answers for Stripe, recording what was asked, so no request leaves the test. */
  function fakeStripe() {
    const asked: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = input instanceof Request ? input.url : String(input);
      asked.push(new URL(url).pathname);
      const body = url.includes("/billing_portal/configurations")
        ? { object: "list", data: [{ id: "bpc_test1", metadata: { "stockroom-portal": "1" } }], has_more: false }
        : url.includes("/billing_portal/sessions")
          ? { id: "bps_test1", url: "https://billing.stripe.com/p/session/test_1" }
          : { error: { message: "not expected in this test" } };
      return new Response(JSON.stringify(body), { status: url.includes("/billing_portal/") ? 200 : 400 });
    });
    return asked;
  }

  it("refuses a member who isn't an admin, before anything reaches Stripe", async () => {
    const boss = await signUp("payer");
    const { claims } = await connect(boss);
    const worker = await signUp("clerk");
    await addMember(worker.userId, String(claims.org_id), "member");
    const { token } = await connect(worker, String(claims.org_id));
    const stripe = watchStripe();

    const result = await callTool("manage_subscription", {}, token);

    expect(result.content[0]!.text).toContain("403 Forbidden: only a company admin can change or cancel the company's plan");
    expect(stripe).toEqual([]);
  });

  it("has nothing to manage on Free", async () => {
    const { token } = await connect(await signUp("free-co"));
    const stripe = watchStripe();
    const result = await callTool("manage_subscription", {}, token);
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("no subscription to change or cancel");
    expect(stripe).toEqual([]);
  });

  it("opens Stripe's portal for a paying company, to change plan or cancel", async () => {
    const { token } = await connect(await signUp("pro-co"));
    database.rows = [paying];
    const asked = fakeStripe();

    const result = await callTool("manage_subscription", {}, token);

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent.checkoutUrl).toBe("https://billing.stripe.com/p/session/test_1");
    expect(asked).toContain("/v1/billing_portal/sessions");
  });

  it("moves Pro to Team on the subscription it has, never with a second Checkout", async () => {
    const { token } = await connect(await signUp("pro-to-team"));
    database.rows = [paying];
    const asked = fakeStripe();

    const result = await callTool("upgrade_plan", { plan: "team" }, token);

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent.checkoutUrl).toContain("billing.stripe.com");
    expect(asked).not.toContain("/v1/checkout/sessions");
  });
});

describe("hints under each limit", () => {
  const at = (plan: PlanId, used: [number, number, number, number]) => ({
    plan,
    month: "2026-12",
    used: { calls: used[0], searches: used[1], purchaseOrders: used[2], importRows: used[3] },
    resetsAt: "2027-01-01T00:00:00.000Z",
  });
  const admin = { offersUpgrades: true, isAdmin: true };

  it("says nothing while there is plenty left", () => {
    expect(noticesFor(at("free", [10, 5, 0, 0]), admin)).toEqual([]);
  });

  it("says when a limit is used up, and what the next plan includes", () => {
    expect(noticesFor(at("free", [10, 30, 0, 0]), admin)).toEqual([
      { meter: "searches", level: "out", text: "Searches are used up until January 1. Pro includes 500 searches a month." },
    ]);
  });

  it("says when a limit is running low, in the right number", () => {
    const [notice] = noticesFor(at("pro", [10, 0, 199, 0]), admin);
    expect(notice).toEqual({ meter: "purchaseOrders", level: "low", text: "Only 1 purchase order left this month. Team includes 1,000 purchase orders a month." });
  });

  it("tells a member to ask an admin", () => {
    const [notice] = noticesFor(at("free", [300, 0, 0, 0]), { offersUpgrades: true, isAdmin: false });
    expect(notice!.text).toContain("Ask a company admin to upgrade.");
  });

  it("suggests no upgrade on Team, or in ChatGPT", () => {
    const [team] = noticesFor(at("team", [24_000, 0, 0, 0]), admin);
    expect(team!.text).toBe("Only 1,000 tool calls left this month. Limits reset on January 1.");
    const [chatgpt] = noticesFor(at("free", [0, 30, 0, 0]), { offersUpgrades: false, isAdmin: true });
    expect(chatgpt!.text).toBe("Searches are used up until January 1.");
  });
});

describe("the tools a ChatGPT listing gets", () => {
  /** Records the tools registered, without a real server. */
  async function toolsFor(offersUpgrades: boolean) {
    const names: string[] = [];
    const server = { registerTool: (name: string) => void names.push(name) } as unknown as McpServer;
    const { registerBillingTools } = await import("../src/tools/billing");
    const unused = () => Promise.reject(new Error("not called"));
    registerBillingTools(server, { orgId: "org-x", userId: "user-x", role: "admin" } as Tenant, {
      billing: unused,
      readPlan: unused,
      recordCheckout: unused,
      createCheckout: unused,
      createPortal: unused,
      usage: unused,
      offersUpgrades,
      plansUrl: "https://example.test/plans",
    });
    return names;
  }

  it("lists no tool that sells or changes a plan in ChatGPT, only the plan and its use", async () => {
    expect(await toolsFor(false)).toEqual(["get_my_plan"]);
    expect(await toolsFor(true)).toEqual(["get_my_plan", "upgrade_plan", "manage_subscription"]);
  });
});

describe("coming back after a cancellation", () => {
  it("opens a new Checkout for a company back on Free, not the portal of its ended subscription", async () => {
    const { token } = await connect(await signUp("returning"));
    // Cancelled: Free again, but Stripe's old ids are still on the row.
    database.rows = [{ plan: "free", status: "canceled", stripe_customer: "cus_old1", stripe_subscription: "sub_old1" }];
    const asked: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = input instanceof Request ? input.url : String(input);
      asked.push(new URL(url).pathname);
      const body = url.includes("/v1/prices")
        ? { object: "list", data: [{ id: "price_test1" }], has_more: false }
        : { id: "cs_test_returning1", url: "https://checkout.stripe.com/c/pay/cs_test_returning1" };
      return new Response(JSON.stringify(body), { status: 200 });
    });

    const result = await callTool("upgrade_plan", { plan: "pro" }, token);

    expect(result.isError, result.content[0]!.text).toBeFalsy();
    expect(result.structuredContent.checkoutUrl).toContain("checkout.stripe.com");
    expect(asked).toContain("/v1/checkout/sessions");
    expect(asked).not.toContain("/v1/billing_portal/sessions");
  });
});
