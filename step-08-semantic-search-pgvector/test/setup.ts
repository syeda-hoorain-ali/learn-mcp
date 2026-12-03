// Creates the auth tables in the test database before the tests run.
import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { vi } from "vitest";
import { directory, SHARED } from "../src/tenancy/router";

const { TEST_MIGRATIONS } = env as unknown as { TEST_MIGRATIONS: D1Migration[] };
await applyD1Migrations(env.AUTH_DB, TEST_MIGRATIONS);

// Every company is on the shared tier unless a test says otherwise, so the
// sign-in tests need no Neon. test/tenancy/ puts the real lookup back.
vi.spyOn(directory, "placementOf").mockResolvedValue(SHARED);
