// The company's plan: what it is, how much of it is used, and upgrading. The
// server makes the Stripe Checkout page for the signed-in company and records
// it; the user pays on Stripe's page, outside the chat (a URL-mode elicitation,
// or a plain link for apps without one); and the plan changes only when Stripe's
// webhook says the payment went through. No card details pass through the chat
// or a screen.
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { inputRequired, type McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { METER_NAMES, METER_TITLES, METERS, PLAN_IDS, PLANS, type PaidPlanId, type PlanId } from "../billing/plans";
import { noticesFor } from "../billing/notices";
import type { CompanyPlan } from "../billing/store";
import type { Query } from "../db";
import type { Usage } from "../state/company-usage";
import { appSupports } from "../tasks/protocol";
import type { Tenant } from "../tenant";
import { WIDGETS } from "../widgets/uris";
import { databaseError, forbidden, onScreen, toolError } from "./results";

export interface BillingDeps {
  /** Runs queries on the company's billing rows, in its own transaction. */
  billing: <Result>(run: (query: Query) => Promise<Result>) => Promise<Result>;
  readPlan: (query: Query) => Promise<CompanyPlan>;
  recordCheckout: (query: Query, sessionId: string, plan: PaidPlanId) => Promise<void>;
  createCheckout: (plan: PaidPlanId) => Promise<{ id: string; url: string }>;
  /** Stripe's customer portal for a company that pays; `switchPlan` opens on choosing a plan. */
  createPortal: (customer: string, switchPlan?: { subscription: string }) => Promise<{ url: string }>;
  /** This month's use, from the company's usage object: what the server enforces. */
  usage: () => Promise<Usage>;
  /** False in a ChatGPT listing, which may not sell or link to checkout. */
  offersUpgrades: boolean;
  plansUrl: string;
}

const RANK: Record<PlanId, number> = { free: 0, pro: 1, team: 2 };
const CHECKOUT_KEY = "checkout";
const PORTAL_KEY = "portal";

const meterSchema = z.object({ meter: z.string(), label: z.string(), used: z.number(), limit: z.number() });
const offerSchema = z.object({
  id: z.enum(["free", "pro", "team"]),
  name: z.string(),
  price: z.number(),
  limits: z.array(z.object({ label: z.string(), limit: z.number() })),
});
const planSchema = z.object({
  plan: z.object({ id: z.enum(["free", "pro", "team"]), name: z.string(), price: z.number() }),
  month: z.string(),
  resets_at: z.string(),
  meters: z.array(meterSchema),
  /** A hint for each limit used up or running low. */
  notices: z.array(z.object({ meter: z.string(), level: z.enum(["out", "low"]), text: z.string() })),
  /** Every plan, to compare. Empty where plans may not be shown (a ChatGPT listing). */
  plans: z.array(offerSchema),
  can_upgrade: z.boolean(),
  is_admin: z.boolean(),
});

export function registerBillingTools(server: McpServer, tenant: Tenant, deps: BillingDeps): void {
  registerAppTool(
    server,
    "get_my_plan",
    {
      title: "Plan and usage",
      description:
        "Show the plan of the user's company on Stockroom (Free, Pro or Team; not the user's own Claude or ChatGPT subscription), how much of each monthly limit it has used, and when the counts start again. Use it when the user asks what plan they are on, how much they have left, or why a limit was reached. It shows a screen with a bar for each limit. Never blocked by a limit.",
      inputSchema: z.strictObject({}),
      outputSchema: planSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: WIDGETS.plan } },
    },
    async () => {
      let usage: Usage;
      try {
        usage = await deps.usage();
      } catch (error) {
        console.error("Could not read the plan's usage:", (error as Error).name);
        return toolError("Could not read the company's plan just now. Try again in a minute.");
      }
      const plan = PLANS[usage.plan];
      const meters = METERS.map((meter) => ({
        meter,
        label: METER_TITLES[meter],
        used: usage.used[meter],
        limit: plan.limits[meter],
      }));
      const lines = METERS.map(
        (meter) => `- ${METER_NAMES[meter]}: ${usage.used[meter]} of ${plan.limits[meter]} used, ${Math.max(0, plan.limits[meter] - usage.used[meter])} left`,
      );
      const plans = deps.offersUpgrades
        ? PLAN_IDS.map((id) => ({
            id,
            name: PLANS[id].name,
            price: PLANS[id].price,
            limits: METERS.map((meter) => ({ label: METER_TITLES[meter], limit: PLANS[id].limits[meter] })),
          }))
        : [];
      const how = !deps.offersUpgrades
        ? ""
        : plan.id === "free"
          ? " An admin can upgrade with upgrade_plan."
          : " An admin can change plan, cancel, update the card or see invoices with manage_subscription.";
      const price = plan.price ? `$${plan.price} a month` : "free";
      const notices = noticesFor(usage, { offersUpgrades: deps.offersUpgrades, isAdmin: tenant.role === "admin" });
      const hints = notices.length ? `\n${notices.map((n) => n.text).join("\n")}` : "";
      return {
        content: [
          {
            type: "text",
            text: `The company is on the ${plan.name} plan${deps.offersUpgrades ? ` (${price})` : ""}. Used this month (${usage.month}), counted for the whole company:\n${lines.join("\n")}\nThe counts start again on ${usage.resetsAt.slice(0, 10)} (UTC).${hints}${how}\n${onScreen("a plan card with a bar for each limit")}`,
          },
        ],
        structuredContent: {
          plan: { id: plan.id, name: plan.name, price: plan.price },
          month: usage.month,
          resets_at: usage.resetsAt,
          meters,
          notices,
          plans,
          can_upgrade: deps.offersUpgrades,
          is_admin: tenant.role === "admin",
        },
      };
    },
  );

  // A listed ChatGPT plugin may not show plans, start a subscription or promote
  // an upgrade (OpenAI's plugin guidelines, 5.1). So there the two tools that
  // would are not offered at all: the model can't call what isn't listed.
  if (!deps.offersUpgrades) return;

  server.registerTool(
    "upgrade_plan",
    {
      title: "Upgrade the company's plan",
      description:
        "Start an upgrade of the user's company on Stockroom (not the user's own Claude or ChatGPT subscription) to the Pro ($29 a month) or Team ($99 a month) plan. Only a company admin may. A company already on Pro moving to Team changes its existing subscription; to move down or cancel, use manage_subscription. Use it when the user asks to upgrade, or after a monthly limit was reached and the user wants more. Payment happens on Stripe's secure page, which opens outside the chat; never ask for card details. The plan changes only once Stripe confirms the payment: use get_my_plan afterwards to check.",
      inputSchema: z.strictObject({
        plan: z.enum(["pro", "team"]).describe("The plan to move to: pro or team."),
      }),
      outputSchema: z.object({ plan: z.enum(["pro", "team"]), checkoutUrl: z.string().nullable() }),
      // It changes nothing by itself, but it is a step towards a payment.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async ({ plan }, ctx) => {
      // Only an owner or admin may commit the company to a payment.
      if (tenant.role !== "admin") return forbidden("change the company's plan");

      // The user came back from the Checkout page we opened for them. The plan
      // changes when Stripe's webhook arrives, not because they said so here.
      if (ctx.mcpReq.inputResponses?.[PORTAL_KEY] !== undefined) return back(plan);
      if (ctx.mcpReq.inputResponses?.[CHECKOUT_KEY] !== undefined) {
        return {
          content: [
            {
              type: "text",
              text: `If the payment went through, the company moves to ${PLANS[plan].name} as soon as Stripe confirms it, usually within a minute. Call get_my_plan to check. If the user closed the page without paying, nothing was charged and the plan is unchanged.`,
            },
          ],
          structuredContent: { plan, checkoutUrl: null },
        };
      }

      let company: CompanyPlan;
      try {
        company = await deps.billing(deps.readPlan);
      } catch (error) {
        return databaseError("read the company's plan", error, tenant);
      }
      const current = company.plan;
      if (RANK[current] >= RANK[plan]) {
        return toolError(
          `The company is already on the ${PLANS[current].name} plan, which includes everything in ${PLANS[plan].name}. Nothing to upgrade.`,
        );
      }
      // Already paying: the plan is changed on the subscription it has, in
      // Stripe's portal. A second Checkout would start a second subscription.
      // A company back on Free keeps its old Stripe ids, but has nothing to change: it pays again through a new Checkout.
      if (company.plan !== "free" && company.customer && company.subscription) {
        return openPortal(ctx, company.customer, {
          subscription: company.subscription,
          ask: `Move from ${PLANS[current].name} to ${PLANS[plan].name} ($${PLANS[plan].price} a month) on Stripe's secure page. Stripe charges the difference for the rest of this month.`,
          plan,
        });
      }
      let session: { id: string; url: string };
      try {
        session = await deps.createCheckout(plan);
        // Recorded before the link goes out, so the webhook can always find the company.
        await deps.billing((query) => deps.recordCheckout(query, session.id, plan));
      } catch (error) {
        console.error(`Could not start a checkout for ${plan}:`, (error as Error).name);
        return toolError("Could not open the payment page just now. Nothing was charged. Try again in a minute.");
      }

      const ask = `Pay for Stockroom ${PLANS[plan].name} ($${PLANS[plan].price} a month) on Stripe's secure page. The page is for this company only and expires in 24 hours.`;
      // An app that can open a page for the user: URL mode, so the card is typed
      // on Stripe's page and never passes through the chat.
      if (appSupports(ctx).urls) {
        return inputRequired({
          inputRequests: { [CHECKOUT_KEY]: inputRequired.elicitUrl({ message: ask, url: session.url }) },
        });
      }
      // Any other app: the same page as a plain link.
      return {
        content: [
          {
            type: "text",
            text: `${ask} Link: ${session.url}\nThe plan changes once Stripe confirms the payment; call get_my_plan afterwards to check. Show the user the link; don't open it or ask for card details. Plans: ${deps.plansUrl}`,
          },
        ],
        structuredContent: { plan, checkoutUrl: session.url },
      };
    },
  );

  /** Stripe's portal, as a page opened outside the chat or as a plain link. */
  async function openPortal(
    ctx: Parameters<Parameters<McpServer["registerTool"]>[2]>[1],
    customer: string,
    how: { subscription?: string; ask: string; plan?: PaidPlanId },
  ) {
    let portal: { url: string };
    try {
      portal = await deps.createPortal(customer, how.subscription ? { subscription: how.subscription } : undefined);
    } catch (error) {
      console.error("Could not open the customer portal:", (error as Error).name);
      return toolError("Could not open Stripe's page just now. Nothing was changed. Try again in a minute.");
    }
    const plan = how.plan ?? null;
    if (appSupports(ctx).urls) {
      return inputRequired({
        inputRequests: { [PORTAL_KEY]: inputRequired.elicitUrl({ message: how.ask, url: portal.url }) },
      });
    }
    return {
      content: [
        {
          type: "text" as const,
          text: `${how.ask} Link: ${portal.url}
The page is for this company only and expires soon. Any change takes effect once Stripe confirms it; call get_my_plan afterwards to check. Show the user the link; don't open it or ask for card details.`,
        },
      ],
      structuredContent: { plan, checkoutUrl: portal.url },
    };
  }

  /** The user came back from Stripe's portal. Nothing changes until Stripe's webhook says so. */
  const back = (plan: PaidPlanId | null) => ({
    content: [
      {
        type: "text" as const,
        text: "Any change the user made on Stripe's page takes effect as soon as Stripe confirms it, usually within a minute. A cancelled plan stays until the end of the month already paid for. Call get_my_plan to check.",
      },
    ],
    structuredContent: { plan, checkoutUrl: null },
  });

  server.registerTool(
    "manage_subscription",
    {
      title: "Change or cancel the company's plan",
      description:
        "Open Stripe's secure page for the user's company's Stockroom subscription (not the user's own Claude or ChatGPT one), where a company admin can switch between Pro and Team, move down a plan, cancel the subscription, update the card or see invoices. Use it when the user asks to downgrade, cancel, change the card or see invoices. Only for a company that already pays; a company on Free uses upgrade_plan. The page opens outside the chat; never ask for card details. Changes take effect once Stripe confirms them, and a cancelled plan stays until the end of the month already paid for.",
      inputSchema: z.strictObject({}),
      outputSchema: z.object({ plan: z.enum(["pro", "team"]).nullable(), checkoutUrl: z.string().nullable() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async (_args, ctx) => {
      if (tenant.role !== "admin") return forbidden("change or cancel the company's plan");
      if (ctx.mcpReq.inputResponses?.[PORTAL_KEY] !== undefined) return back(null);
      let company: CompanyPlan;
      try {
        company = await deps.billing(deps.readPlan);
      } catch (error) {
        return databaseError("read the company's plan", error, tenant);
      }
      if (!company.customer || company.plan === "free") {
        return toolError("The company is on the Free plan, so there is no subscription to change or cancel. To move to a paid plan, use upgrade_plan.");
      }
      return openPortal(ctx, company.customer, {
        ask: `Manage Stockroom ${PLANS[company.plan].name} on Stripe's secure page: change plan, cancel, update the card or see invoices.`,
      });
    },
  );
}
