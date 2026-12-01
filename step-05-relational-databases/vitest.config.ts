import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // Runs the tests inside the Workers runtime, with the same config we deploy.
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          // Test-only values. The deployed secret is set with `wrangler secret put`.
          BASE_URL: "http://localhost:8787",
          BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else-0000",
          // Overrides .dev.vars, so tests can never reach your real database.
          DATABASE_URL: "postgresql://nobody:none@database.invalid/none",
          TEST_MIGRATIONS: await readD1Migrations("./migrations"),
        },
      },
    })),
  ],
  // db/test runs separately, in Node (vitest.db.config.ts).
  test: { include: ["test/**/*.test.ts"], setupFiles: ["./test/setup.ts"] },
});
