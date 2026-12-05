import { defineConfig } from "vitest/config";

// The database tests run in Node, against PGlite: a real Postgres that lives in
// memory, so they need no network and no secrets.
export default defineConfig({
  test: { include: ["db/test/**/*.test.ts"], testTimeout: 30_000, hookTimeout: 60_000 },
});
