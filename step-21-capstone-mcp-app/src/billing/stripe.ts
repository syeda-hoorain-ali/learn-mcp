// The only file that talks to Stripe and the only one that reads its secrets
// (ARCHITECTURE.md, rule 5). It makes Checkout sessions and checks that a
// webhook really came from Stripe. Payment itself happens on Stripe's page.
import { env } from "cloudflare:workers";
import Stripe from "stripe";
import { PLANS, type PaidPlanId } from "./plans";

/** Made when first needed, so a missing key stops only billing. */
let client: Stripe | undefined;
function stripe(): Stripe {
  const key = env.STRIPE_SECRET_KEY;
  // Test mode only in this bootcamp: a live key is refused outright.
  if (!key || !/^(sk|rk)_test_/.test(key)) throw new Error("Stripe is not set up with a test-mode key");
  // Workers have fetch and Web Crypto, not Node's http module.
  // fetch is looked up on each request, so tests can stand in for Stripe.
  return (client ??= new Stripe(key, { httpClient: Stripe.createFetchHttpClient((input, init) => fetch(input, init)) }));
}

export interface CheckoutSession {
  id: string;
  url: string;
}

/**
 * A Stripe Checkout page for one company to subscribe to one plan. The server
 * makes it for the signed-in company; the caller records its id against that
 * company before giving out the link.
 */
export async function createCheckout(plan: PaidPlanId, baseUrl: string): Promise<CheckoutSession> {
  const lookupKey = PLANS[plan].lookupKey!;
  const { data } = await stripe().prices.list({ lookup_keys: [lookupKey], active: true, limit: 1 });
  const price = data[0];
  if (!price) throw new Error(`No Stripe price for ${lookupKey}. Run npm run stripe:setup.`);
  const session = await stripe().checkout.sessions.create({
    mode: "subscription",
    line_items: [{ price: price.id, quantity: 1 }],
    // Where Stripe sends the user afterwards: plain pages that say to go back to
    // the chat. The plan changes only when the webhook arrives, not here.
    success_url: `${baseUrl}/billing/done`,
    cancel_url: `${baseUrl}/billing/cancelled`,
  });
  if (!session.url) throw new Error("Stripe returned a Checkout session without a link");
  return { id: session.id, url: session.url };
}

/**
 * The event in a webhook request, or null if its signature doesn't match. The
 * raw body must be checked as sent: parsing it first would change the bytes.
 */
export async function verifiedEvent(request: Request): Promise<Stripe.Event | null> {
  const signature = request.headers.get("stripe-signature");
  const secret = env.STRIPE_WEBHOOK_SECRET;
  if (!signature || !secret) return null;
  const body = await request.text();
  try {
    return await stripe().webhooks.constructEventAsync(
      body,
      signature,
      secret,
      undefined,
      Stripe.createSubtleCryptoProvider(),
    );
  } catch {
    return null;
  }
}

/** Marks the portal settings that `npm run stripe:setup` made, so the server finds them. */
export const PORTAL_TAG = "stockroom-portal";

/**
 * A Stripe customer portal page for a company that already pays: change plan,
 * cancel, update the card, see invoices. Stripe sends the result to the
 * webhook, which changes the plan as it does after Checkout.
 *
 * `switchPlan` opens straight on choosing a plan, for an upgrade from a paid plan:
 * a second Checkout would start a second subscription.
 */
export async function createPortal(
  customer: string,
  baseUrl: string,
  switchPlan?: { subscription: string },
): Promise<{ url: string }> {
  const { data } = await stripe().billingPortal.configurations.list({ active: true, limit: 100 });
  const configuration = data.find((c) => c.metadata?.[PORTAL_TAG] === "1");
  if (!configuration) throw new Error("No Stockroom portal settings in Stripe. Run npm run stripe:setup.");
  const session = await stripe().billingPortal.sessions.create({
    customer,
    configuration: configuration.id,
    return_url: `${baseUrl}/billing/returned`,
    ...(switchPlan
      ? { flow_data: { type: "subscription_update", subscription_update: { subscription: switchPlan.subscription } } }
      : {}),
  });
  return { url: session.url };
}
