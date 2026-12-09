import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { testNeon } from "./test/support/neon";
import { hideExpectedWorkflowErrors } from "./test/support/quiet";

hideExpectedWorkflowErrors();

// Overrides .env, so tests can never reach your real database.
process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE =
  "postgresql://nobody:none@database.invalid:5432/shared";
process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE =
  "postgresql://nobody:none@database.invalid:5432/enterprise";

export default defineConfig({
  // Runs the tests inside the Workers runtime, with the same config we deploy.
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: "./wrangler.jsonc" },
      // The AI binding would otherwise call Cloudflare: tests need no network or login.
      remoteBindings: false,
      miniflare: {
        // Real Postgres for test/tenancy/, served from Node.
        serviceBindings: { TEST_NEON: testNeon },
        bindings: {
          // Test-only values. The deployed secret is set with `wrangler secret put`.
          BASE_URL: "http://localhost:8787",
          EMBEDDINGS: "test",
          BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else-0000",
          REQUEST_STATE_SECRET: "test-only-confirmation-seal-not-used-elsewhere-0000",
          // Not real Stripe values: no test may reach Stripe.
          STRIPE_SECRET_KEY: "sk_test_not-a-real-key-tests-never-reach-stripe",
          STRIPE_WEBHOOK_SECRET: "whsec_test_only_signing_secret_0000",
          TEST_MIGRATIONS: await readD1Migrations("./migrations"),
        },
      },
    })),
  ],
  // db/test runs separately, in Node (vitest.db.config.ts).
  // One worker: the tenancy tests share one real Postgres, and run in parallel they fail at random.
  // Files share one Workers runtime (isolate: false), so each file doesn't pay its
  // own start-up of about 14 seconds. That took the suite from about 6.5 to 5 minutes.
  // The price: module state and spies can leak from one file into the next, so a file
  // that replaces something shared must put it back (see test/tenancy/world.ts).
  // The tests that sign in a user and run a confirmation take 5 to 7 seconds, past
  // Vitest's 5-second default, so on a busy machine they failed at random. 30 seconds
  // still catches a real hang.
  test: {
    include: ["test/**/*.test.ts"],
    setupFiles: ["./test/setup.ts"],
    maxWorkers: 1,
    isolate: false,
    testTimeout: 30_000,
  },
});
