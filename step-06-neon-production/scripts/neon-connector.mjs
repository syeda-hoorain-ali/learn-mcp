// Gives the connector role a new password and saves its connection string in
// .env, which `wrangler dev` uses for the Hyperdrive binding. Nothing secret is
// printed. Run it after migrating. If you run it again later, also update
// Hyperdrive with `npm run neon:hyperdrive`.
//
//   npm run neon:connector
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { connectAsOwner, ownerUrl } from "./lib/owner.mjs";

// Letters, digits, - and _ only, so it is safe inside SQL and a URL.
const password = randomBytes(32).toString("base64url");

const client = await connectAsOwner();
try {
  // ALTER ROLE can't take a $1 parameter.
  await client.query(`ALTER ROLE app_connector WITH LOGIN PASSWORD '${password}'`);
} finally {
  await client.end();
}

const url = ownerUrl();
url.username = "app_connector";
url.password = password;
writeFileSync(
  ".env",
  `# Neon, connector role. Written by npm run neon:connector. Never commit this file.
CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE=${url}
`,
);
console.log("Saved the connector role's connection string in .env");
