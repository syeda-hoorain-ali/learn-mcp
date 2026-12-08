// Secrets aren't listed in wrangler.jsonc, so `wrangler types` can't know about
// them. Declare them here.
declare namespace Cloudflare {
  interface Env {
    BETTER_AUTH_SECRET: string;
    /** Seals confirmations. At least 32 bytes. */
    REQUEST_STATE_SECRET: string;
    /** "test" selects the offline test embedder. Never set on the deployed Worker. */
    EMBEDDINGS?: string;
  }
}

// Wrangler bundles an imported .html file as its text.
declare module "*.html" {
  const text: string;
  export default text;
}
