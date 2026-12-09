// Secrets aren't listed in wrangler.jsonc, so `wrangler types` can't know about
// them. Declare them here.
declare namespace Cloudflare {
  interface Env {
    BETTER_AUTH_SECRET: string;
    /** Seals confirmations. At least 32 bytes. */
    REQUEST_STATE_SECRET: string;
    /** Stripe, test mode only (sk_test_ or rk_test_). Read only in src/billing/stripe.ts. */
    STRIPE_SECRET_KEY: string;
    /** Signs the webhooks Stripe sends to /stripe/webhook (whsec_). */
    STRIPE_WEBHOOK_SECRET: string;
    /** "test" selects the offline test embedder. Never set on the deployed Worker. */
    EMBEDDINGS?: string;
  }
}

// Wrangler bundles an imported .html file as its text.
declare module "*.html" {
  const text: string;
  export default text;
}
