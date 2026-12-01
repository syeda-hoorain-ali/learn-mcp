// Gives the read-only role a new password and saves its connection string as
// DATABASE_URL in .dev.vars, which the Worker uses. Nothing secret is printed.
// Run it after the first migration, and again whenever you want a new password.
//
//   npm run neon:reader
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { connectAsOwner, ownerUrl } from "./lib/owner.mjs";

// Letters, digits, - and _ only, so it is safe inside SQL and a URL.
const password = randomBytes(32).toString("base64url");

const client = await connectAsOwner();
try {
  // ALTER ROLE can't take a $1 parameter.
  await client.query(`ALTER ROLE app_reader WITH LOGIN PASSWORD '${password}'`);
} finally {
  await client.end();
}

const url = ownerUrl();
url.username = "app_reader";
url.password = password;
const line = `DATABASE_URL=${url}`;

const before = existsSync(".dev.vars") ? readFileSync(".dev.vars", "utf8") : "";
const after = /^DATABASE_URL=.*$/m.test(before)
  ? before.replace(/^DATABASE_URL=.*$/m, () => line)
  : `${before.trimEnd()}\n\n# Neon, read-only role. The Worker connects with this.\n${line}\n`;
writeFileSync(".dev.vars", after);
console.log("Saved DATABASE_URL for app_reader in .dev.vars");
