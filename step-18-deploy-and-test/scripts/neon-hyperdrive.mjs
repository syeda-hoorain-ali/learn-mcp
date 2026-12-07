// Creates this environment's Hyperdrive configs, or updates them, from the
// connector strings that npm run neon:connector saved. Query caching stays off:
// the cache can't see which company a transaction set, so it could answer one
// company with another's rows.
//
//   npm run neon:hyperdrive                   staging
//   npm run neon:hyperdrive -- --production   production
//
// Each binding appears once per environment in wrangler.jsonc, so the script
// finds the right line by the config name in the comment after it, for example
//   { "binding": "HYPERDRIVE", "id": "…" } // learn-mcp-step-18-staging
// It updates an existing config only if Cloudflare says that id has this name,
// so a copied id from another step is never changed.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { DATABASES, localVariable } from "./lib/databases.mjs";
import { CONNECTOR_FILE } from "./lib/stage.mjs";

const connectors = readFileSync(CONNECTOR_FILE, "utf8");
const wrangler = (args) =>
  spawnSync(process.execPath, ["node_modules/wrangler/bin/wrangler.js", ...args], {
    encoding: "utf8",
    env: { ...process.env, CI: "true" },
  });

for (const target of DATABASES) {
  const url = connectors.match(new RegExp(`^${localVariable(target.binding)}=(\\S+)$`, "m"))?.[1];
  const line = new RegExp(`("id": ")([0-9a-f]{32})(" \\},? ?// ${target.hyperdrive}$)`, "m");
  const config = readFileSync("wrangler.jsonc", "utf8");
  const id = config.match(line)?.[2];
  if (!url || !id) {
    console.error(`Run npm run neon:connector first, and keep the "// ${target.hyperdrive}" line in wrangler.jsonc.`);
    process.exit(1);
  }
  // All zeros is the placeholder from before the config existed.
  const exists = !/^0+$/.test(id);
  if (exists) {
    const shown = wrangler(["hyperdrive", "get", id]);
    if (!`${shown.stdout}`.includes(`"name": "${target.hyperdrive}"`)) {
      console.error(`The id for ${target.hyperdrive} belongs to another config. Set it to zeros to create a new one.`);
      process.exit(1);
    }
  }

  const done = wrangler([
    "hyperdrive",
    ...(exists ? ["update", id] : ["create", target.hyperdrive]),
    `--connection-string=${url}`,
    "--caching-disabled",
  ]);
  // Never echo the connection string or its password.
  const output = `${done.stdout}${done.stderr}`
    .replaceAll(url, "<connection string>")
    .replaceAll(new URL(url).password, "<password>");
  const saved = exists ? id : output.match(/\b[0-9a-f]{32}\b/)?.[0];
  if (done.status !== 0 || !saved) {
    console.error(output);
    process.exit(1);
  }
  if (!exists) writeFileSync("wrangler.jsonc", config.replace(line, `$1${saved}$3`));
  console.log(`${exists ? "Updated" : "Created"} ${target.hyperdrive}, caching off.`);
}
