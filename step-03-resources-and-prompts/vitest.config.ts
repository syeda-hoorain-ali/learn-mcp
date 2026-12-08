import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // Runs the tests inside the Workers runtime, with the same config we deploy.
  plugins: [cloudflareTest({ wrangler: { configPath: "./wrangler.jsonc" } })],
  // The first call in a file starts the Workers runtime, which can take longer
  // than the default 5 seconds on a slow machine.
  test: { testTimeout: 30_000 },
});
