// Secrets aren't listed in wrangler.jsonc, so `wrangler types` can't know about
// them. Declare them here.
declare namespace Cloudflare {
  interface Env {
    BETTER_AUTH_SECRET: string;
    /** "test" selects the offline test embedder. Never set on the deployed Worker. */
    EMBEDDINGS?: string;
  }
}
