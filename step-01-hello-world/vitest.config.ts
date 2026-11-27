import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // Runs the tests inside the Workers runtime, with the same config we deploy.
  plugins: [cloudflareTest({ wrangler: { configPath: "./wrangler.jsonc" } })],
});
