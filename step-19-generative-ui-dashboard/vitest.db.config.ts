import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

// The database tests run in Node, against PGlite: a real Postgres that lives in
// memory, so they need no network and no secrets.
export default defineConfig({
  // src/observability.ts imports a Workers-only module for tracing.
  resolve: {
    alias: { "cloudflare:workers": resolve(import.meta.dirname, "db/test/cloudflare-workers-stub.ts") },
  },
  test: { include: ["db/test/**/*.test.ts"], testTimeout: 30_000, hookTimeout: 60_000 },
});
