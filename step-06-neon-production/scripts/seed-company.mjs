// Gives your own company a copy of the sample sales, so your account sees them.
// It looks your company up in D1, then copies the rows in Neon.
//
//   npm run sales:seed -- <your-email> [--local]
//
// --local looks the account up in the local D1 database. The Neon branch is the
// one in DATABASE_OWNER_URL either way.
import { spawnSync } from "node:child_process";
import { connectAsOwner } from "./lib/owner.mjs";
import { seedCompany } from "./lib/seed.ts";

const args = process.argv.slice(2);
const target = args.includes("--local") ? "--local" : "--remote";
const email = args.find((a) => !a.startsWith("--"))?.toLowerCase() ?? "";

// The value goes into SQL text, so allow only characters that can't end a string.
if (!/^[a-z0-9._+-]+@[a-z0-9.-]+$/.test(email)) {
  console.error("Usage: npm run sales:seed -- <your-email> [--local]");
  process.exit(1);
}

// The user's personal company, as in add-member.mjs.
const sql = `SELECT o."id" AS id FROM "user" u
JOIN "organization" o ON o."slug" = 'personal-' || u."id" WHERE u."email" = '${email}'`;
const found = spawnSync(
  process.execPath,
  ["node_modules/wrangler/bin/wrangler.js", "d1", "execute", "AUTH_DB", target, "--json", "--command", sql],
  { encoding: "utf8" },
);
if (found.status !== 0) {
  console.error(found.stderr || found.stdout);
  process.exit(1);
}
const orgId = JSON.parse(found.stdout)[0]?.results[0]?.id;
if (!orgId) {
  console.error("No account has that email. Sign up on the server first.");
  process.exit(1);
}

const client = await connectAsOwner();
try {
  const copied = await seedCompany(
    {
      exec: (text) => client.query(text),
      rows: async (text, values) => (await client.query(text, values)).rows,
    },
    orgId,
  );
  console.table(copied);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await client.end();
}
