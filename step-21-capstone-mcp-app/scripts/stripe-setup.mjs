// Creates Stockroom's plans in Stripe (test mode only) and the webhook endpoint
// that tells this server when a company pays or cancels. Safe to run again: a
// price is found by its lookup key, and an existing endpoint is kept.
//
//   npm run stripe:setup                 products, prices and the endpoint
//   npm run stripe:setup -- --rotate     also replaces the endpoint, for a new secret
//
// Reads STRIPE_SECRET_KEY from .dev.vars and refuses a live key. Stripe shows an
// endpoint's signing secret only when it is created, so the script saves it in
// .dev.vars as STRIPE_WEBHOOK_SECRET. Nothing secret is printed.
import { readFileSync, writeFileSync } from "node:fs";
import Stripe from "stripe";

process.loadEnvFile(".dev.vars");
const key = process.env.STRIPE_SECRET_KEY ?? "";
if (!/^(sk|rk)_test_/.test(key)) {
  console.error("Set STRIPE_SECRET_KEY in .dev.vars to a test-mode key (sk_test_ or rk_test_).");
  process.exit(1);
}
const stripe = new Stripe(key);

// The paid plans. The server asks Stripe for a price by its lookup key, so no
// price id is copied into the code or the config. Keep in step with src/billing/plans.ts.
const PLANS = [
  { lookupKey: "stockroom_pro_monthly", name: "Stockroom Pro", amount: 2900 },
  { lookupKey: "stockroom_team_monthly", name: "Stockroom Team", amount: 9900 },
];
const EVENTS = ["checkout.session.completed", "customer.subscription.updated", "customer.subscription.deleted"];

const wrangler = readFileSync("wrangler.jsonc", "utf8");
const baseUrl = wrangler.match(/"production"[\s\S]*?"BASE_URL":\s*"([^"]+)"/)?.[1];
if (!baseUrl) throw new Error("No production BASE_URL in wrangler.jsonc");
const endpointUrl = `${baseUrl}/stripe/webhook`;

for (const plan of PLANS) {
  const { data } = await stripe.prices.list({ lookup_keys: [plan.lookupKey], limit: 1 });
  if (data.length) {
    console.log(`Price ${plan.lookupKey} already exists.`);
    continue;
  }
  const product = await stripe.products.create({ name: plan.name });
  await stripe.prices.create({
    product: product.id,
    currency: "usd",
    unit_amount: plan.amount,
    recurring: { interval: "month" },
    lookup_key: plan.lookupKey,
  });
  console.log(`Created ${plan.name}, $${plan.amount / 100} a month (${plan.lookupKey}).`);
}

// The Stockroom icon on each product, so Checkout and the customer portal show
// it instead of Stripe's grey placeholder. Stripe wants a public URL, so the PNG
// is uploaded once and shared through a file link. Products that have an image
// are left alone.
let iconUrl;
for (const plan of PLANS) {
  const { data } = await stripe.prices.list({ lookup_keys: [plan.lookupKey], limit: 1 });
  const product = await stripe.products.retrieve(String(data[0].product));
  if (product.images.length) continue;
  if (!iconUrl) {
    const file = await stripe.files.create({
      purpose: "business_logo",
      file: { data: readFileSync("brand/stockroom-icon.png"), name: "stockroom-icon.png", type: "application/octet-stream" },
    });
    iconUrl = (await stripe.fileLinks.create({ file: file.id })).url;
  }
  await stripe.products.update(product.id, { images: [iconUrl] });
  console.log(`Added the Stockroom icon to ${product.name}.`);
}

// The customer portal, where a paying company changes plan or cancels. Its
// settings are made here and found by the server through their metadata.
const products = [];
for (const plan of PLANS) {
  const { data } = await stripe.prices.list({ lookup_keys: [plan.lookupKey], limit: 1 });
  products.push({ product: String(data[0].product), prices: [data[0].id] });
}
const portal = {
  business_profile: { headline: "Stockroom: change your plan, cancel, or update your card." },
  default_return_url: `${baseUrl}/billing/returned`,
  features: {
    subscription_update: {
      enabled: true,
      default_allowed_updates: ["price"],
      products,
      // A move up is charged for the rest of the month at once; a move down
      // waits for the end of the month the company already paid for.
      proration_behavior: "create_prorations",
      schedule_at_period_end: { conditions: [{ type: "decreasing_item_amount" }] },
    },
    // Ends at the end of the paid month, so nobody loses what they paid for.
    subscription_cancel: { enabled: true, mode: "at_period_end", cancellation_reason: { enabled: true, options: ["too_expensive", "unused", "other"] } },
    payment_method_update: { enabled: true },
    invoice_history: { enabled: true },
  },
  metadata: { "stockroom-portal": "1" },
};
const configs = await stripe.billingPortal.configurations.list({ active: true, limit: 100 });
const mine = configs.data.find((c) => c.metadata?.["stockroom-portal"] === "1");
if (mine) {
  await stripe.billingPortal.configurations.update(mine.id, portal);
  console.log("Updated the customer portal settings.");
} else {
  await stripe.billingPortal.configurations.create(portal);
  console.log("Created the customer portal settings.");
}

const endpoints = await stripe.webhookEndpoints.list({ limit: 100 });
const existing = endpoints.data.filter((endpoint) => endpoint.url === endpointUrl);
if (existing.length && !process.argv.includes("--rotate")) {
  console.log(`The webhook endpoint ${endpointUrl} already exists. Use --rotate for a new secret.`);
} else {
  for (const endpoint of existing) await stripe.webhookEndpoints.del(endpoint.id);
  const endpoint = await stripe.webhookEndpoints.create({ url: endpointUrl, enabled_events: EVENTS });
  const vars = readFileSync(".dev.vars", "utf8");
  const line = `STRIPE_WEBHOOK_SECRET=${endpoint.secret}`;
  writeFileSync(
    ".dev.vars",
    /^STRIPE_WEBHOOK_SECRET=.*$/m.test(vars) ? vars.replace(/^STRIPE_WEBHOOK_SECRET=.*$/m, line) : `${vars.trimEnd()}\n${line}\n`,
  );
  console.log(`Created the webhook endpoint ${endpointUrl} and saved its secret in .dev.vars.`);
  console.log("Set it on the Worker too: npx wrangler secret put STRIPE_WEBHOOK_SECRET --env production");
}
