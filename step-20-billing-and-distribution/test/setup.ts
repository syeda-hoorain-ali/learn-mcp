// Creates the auth tables in the test database before the tests run.
import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { vi } from "vitest";
import { directory, SHARED } from "../src/tenancy/router";
import type { PlanId } from "../src/billing/plans";
import { CompanyUsage } from "../src/state/company-usage";

const { TEST_MIGRATIONS } = env as unknown as { TEST_MIGRATIONS: D1Migration[] };
await applyD1Migrations(env.AUTH_DB, TEST_MIGRATIONS);

// Every company is on the shared tier unless a test says otherwise, so the
// sign-in tests need no Neon. test/tenancy/ puts the real lookup back.
vi.spyOn(directory, "placementOf").mockResolvedValue(SHARED);

// Events are queued around every saved order. Tests deliver those messages
// themselves (test/tenancy/events.test.ts), so the local queue never runs them
// in the background, in the middle of another test.
vi.spyOn(env.EVENT_QUEUE, "send").mockResolvedValue(undefined as never);

// Every company is on the Team plan unless a test says otherwise, so the many
// calls the other tests make never meet the Free plan's monthly limits.
// test/billing.test.ts puts the stored plan back to test the limits themselves.
// `plan` is private; reached by name only here.
vi.spyOn(CompanyUsage.prototype as unknown as { plan: () => PlanId }, "plan").mockReturnValue("team");
