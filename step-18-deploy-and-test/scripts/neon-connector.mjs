// Gives the connector role a new password and saves one connection string per
// database: staging's in .env, which `wrangler dev` uses for the Hyperdrive
// bindings, production's in .env.production.
// Nothing secret is printed. A role belongs to the whole branch, so it has one
// password. If you run this again, also run `npm run neon:hyperdrive`.
//
//   npm run neon:connector [-- --production]
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { DATABASES, localVariable } from "./lib/databases.mjs";
import { connectAsOwner, ownerUrl } from "./lib/owner.mjs";
import { CONNECTOR_FILE, STAGE } from "./lib/stage.mjs";

// Letters, digits, - and _ only, so it is safe inside SQL and a URL.
const password = randomBytes(32).toString("base64url");

const client = await connectAsOwner();
try {
  // ALTER ROLE can't take a $1 parameter.
  await client.query(`ALTER ROLE app_connector WITH LOGIN PASSWORD '${password}'`);
} finally {
  await client.end();
}

const lines = DATABASES.map((target) => {
  const url = ownerUrl(target);
  url.username = "app_connector";
  url.password = password;
  return `${localVariable(target.binding)}=${url}`;
});
writeFileSync(
  CONNECTOR_FILE,
  `# Neon, connector role (${STAGE}). Written by npm run neon:connector. Never commit this file.\n${lines.join("\n")}\n`,
);
console.log(`Saved the connector role's connection strings in ${CONNECTOR_FILE}`);
