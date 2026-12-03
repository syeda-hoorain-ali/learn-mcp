// Creates this step's Hyperdrive config, or updates it, from the connection
// string in .env. Query caching stays off: the cache can't see which company a
// transaction set, so it could answer one company with another's rows.
//
//   npm run neon:hyperdrive
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const NAME = "learn-mcp-step-06";
const url = readFileSync(".env", "utf8").match(
  /^CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE=(\S+)$/m,
)?.[1];
if (!url) {
  console.error("Run npm run neon:connector first.");
  process.exit(1);
}

const BINDING = /("binding": "HYPERDRIVE",\s*"id": ")([0-9a-f]{32})/;
const config = readFileSync("wrangler.jsonc", "utf8");
const id = config.match(BINDING)?.[2];
// All zeros is the placeholder from before the config existed.
const exists = id && !/^0+$/.test(id);

const done = spawnSync(
  process.execPath,
  [
    "node_modules/wrangler/bin/wrangler.js",
    "hyperdrive",
    ...(exists ? ["update", id] : ["create", NAME]),
    `--connection-string=${url}`,
    "--caching-disabled",
  ],
  { encoding: "utf8", env: { ...process.env, CI: "true" } },
);
// Never echo the connection string or its password.
const output = `${done.stdout}${done.stderr}`
  .replaceAll(url, "<connection string>")
  .replaceAll(new URL(url).password, "<password>");
if (done.status !== 0) {
  console.error(output);
  process.exit(1);
}
if (exists) {
  console.log(`Updated Hyperdrive config ${id}, caching off.`);
} else {
  const created = output.match(/\b[0-9a-f]{32}\b/)?.[0];
  if (!created) {
    console.error(output);
    process.exit(1);
  }
  writeFileSync("wrangler.jsonc", config.replace(BINDING, `$1${created}`));
  console.log(`Created Hyperdrive config ${created}, caching off, and saved it in wrangler.jsonc.`);
}
