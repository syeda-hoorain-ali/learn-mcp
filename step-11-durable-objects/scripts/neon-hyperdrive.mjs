// Creates this step's Hyperdrive configs, or updates them, from the connection
// strings in .env. Query caching stays off: the cache can't see which company a
// transaction set, so it could answer one company with another's rows.
//
//   npm run neon:hyperdrive
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { DATABASES, localVariable } from "./lib/databases.mjs";

const env = readFileSync(".env", "utf8");

for (const target of DATABASES) {
  const url = env.match(new RegExp(`^${localVariable(target.binding)}=(\\S+)$`, "m"))?.[1];
  const binding = new RegExp(`("binding": "${target.binding}",\\s*"id": ")([0-9a-f]{32})`);
  const config = readFileSync("wrangler.jsonc", "utf8");
  const id = config.match(binding)?.[2];
  if (!url || !id) {
    console.error(`Run npm run neon:connector first, and keep ${target.binding} in wrangler.jsonc.`);
    process.exit(1);
  }
  // All zeros is the placeholder from before the config existed.
  const exists = !/^0+$/.test(id);

  const done = spawnSync(
    process.execPath,
    [
      "node_modules/wrangler/bin/wrangler.js",
      "hyperdrive",
      ...(exists ? ["update", id] : ["create", target.hyperdrive]),
      `--connection-string=${url}`,
      "--caching-disabled",
    ],
    { encoding: "utf8", env: { ...process.env, CI: "true" } },
  );
  // Never echo the connection string or its password.
  const output = `${done.stdout}${done.stderr}`
    .replaceAll(url, "<connection string>")
    .replaceAll(new URL(url).password, "<password>");
  const saved = exists ? id : output.match(/\b[0-9a-f]{32}\b/)?.[0];
  if (done.status !== 0 || !saved) {
    console.error(output);
    process.exit(1);
  }
  if (!exists) writeFileSync("wrangler.jsonc", config.replace(binding, `$1${saved}`));
  console.log(`${exists ? "Updated" : "Created"} ${target.hyperdrive}, caching off.`);
}
