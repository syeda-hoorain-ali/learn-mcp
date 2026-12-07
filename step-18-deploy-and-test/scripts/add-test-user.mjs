// Creates a test user straight in an environment's sign-in database, with the
// same rows a real sign-up and first sign-in make: the user, a password
// account (hashed with Better Auth's own hashPassword), and a personal company
// the user is admin of. So a fresh environment can be seeded and checked before
// anyone signs in by hand. Running it again for the same email does nothing.
//
//   $env:TEST_USER_PASSWORD = "..."     (PowerShell; never put it on the command line)
//   npm run user:add -- <email> "<name>" [--production]
//
// Only for test users. Real users sign up themselves.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { STAGE } from "./lib/stage.mjs";

const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const email = args[0]?.toLowerCase() ?? "";
const name = args[1] ?? "";
const password = process.env.TEST_USER_PASSWORD ?? "";

// The values go into SQL text, so allow only characters that can't end a string.
if (!/^[a-z0-9._+-]+@[a-z0-9.-]+$/.test(email) || !/^[A-Za-z0-9 ._-]{1,60}$/.test(name)) {
  console.error('Usage: npm run user:add -- <email> "<name>" [--production]');
  process.exit(1);
}
// The server's own rule (emailAndPassword.minPasswordLength).
if (password.length < 10) {
  console.error("Set TEST_USER_PASSWORD to at least 10 characters.");
  process.exit(1);
}

// Better Auth's ids: 32 letters and digits.
const id = () => {
  const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  return [...randomBytes(32)].map((b) => letters[b % letters.length]).join("");
};
const userId = id();
const orgId = id();
const now = new Date().toISOString();
// salt:key in hex, so it is safe inside SQL text.
const hash = await hashPassword(password);
if (!/^[0-9a-f]+:[0-9a-f]+$/.test(hash)) throw new Error("Unexpected hash format");

// Each row is added only if the email is new, so a second run changes nothing.
const isNew = `NOT EXISTS (SELECT 1 FROM "user" WHERE "email" = '${email}')`;
const sql = `
INSERT INTO "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt")
  SELECT '${userId}', '${name}', '${email}', 0, '${now}', '${now}' WHERE ${isNew};
INSERT INTO "account" ("id", "accountId", "providerId", "userId", "password", "createdAt", "updatedAt")
  SELECT '${id()}', '${userId}', 'credential', '${userId}', '${hash}', '${now}', '${now}'
  WHERE EXISTS (SELECT 1 FROM "user" WHERE "id" = '${userId}');
INSERT INTO "organization" ("id", "name", "slug", "createdAt")
  SELECT '${orgId}', '${name}''s company', 'personal-${userId}', '${now}'
  WHERE EXISTS (SELECT 1 FROM "user" WHERE "id" = '${userId}');
INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt")
  SELECT '${id()}', '${orgId}', '${userId}', 'admin', '${now}'
  WHERE EXISTS (SELECT 1 FROM "organization" WHERE "id" = '${orgId}');
SELECT u."email", o."name" AS company, m."role" FROM "user" u
  JOIN "member" m ON m."userId" = u."id" JOIN "organization" o ON o."id" = m."organizationId"
  WHERE u."email" = '${email}';`;

const done = spawnSync(
  process.execPath,
  ["node_modules/wrangler/bin/wrangler.js", "d1", "execute", "AUTH_DB", "--remote", "--json", "--command", sql],
  { encoding: "utf8" },
);
if (done.status !== 0) {
  console.error(done.stderr || done.stdout);
  process.exit(1);
}
const rows = JSON.parse(done.stdout).at(-1)?.results ?? [];
console.log(`${STAGE}: ${rows.map((r) => `${r.email}, ${r.company}, ${r.role}`).join("; ") || "nothing found"}`);
