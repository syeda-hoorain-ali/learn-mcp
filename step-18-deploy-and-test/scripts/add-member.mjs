// Adds a signed-up user to another user's personal company. It writes straight to
// D1, so only someone with access to the Cloudflare account can run it.
//
//   npm run member:add -- <admin-email> <new-email> [member|admin] [--local] [--production]
import { spawnSync } from "node:child_process";
// Staging unless --production: sets the Wrangler environment for --remote.
import "./lib/stage.mjs";

const args = process.argv.slice(2);
const target = args.includes("--local") ? "--local" : "--remote";
const [admin, added, role = "member"] = args.filter((a) => !a.startsWith("--"));

// The values go into SQL text, so allow only characters that can't end a string.
const EMAIL = /^[a-z0-9._+-]+@[a-z0-9.-]+$/;
const emails = [admin, added].map((email) => email?.toLowerCase() ?? "");
if (!emails.every((e) => EMAIL.test(e)) || !["member", "admin"].includes(role)) {
  console.error("Usage: npm run member:add -- <admin-email> <new-email> [member|admin] [--local]");
  process.exit(1);
}
const [adminEmail, addedEmail] = emails;

const sql = `
INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt")
SELECT lower(hex(randomblob(16))), o."id", n."id", '${role}', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM "user" a
JOIN "organization" o ON o."slug" = 'personal-' || a."id"
JOIN "user" n ON n."email" = '${addedEmail}'
WHERE a."email" = '${adminEmail}'
  AND NOT EXISTS (SELECT 1 FROM "member" x WHERE x."organizationId" = o."id" AND x."userId" = n."id")
RETURNING "organizationId", "role"`;

const result = spawnSync(
  process.execPath,
  ["node_modules/wrangler/bin/wrangler.js", "d1", "execute", "AUTH_DB", target, "--command", sql],
  { stdio: "inherit" },
);
console.log(
  "An empty result means nothing was added: check that both people have signed up and that the second isn't already a member.",
);
process.exit(result.status ?? 1);
