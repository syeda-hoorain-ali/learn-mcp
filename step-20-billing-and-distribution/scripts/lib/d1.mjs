// Runs one statement on the sign-in database with Wrangler, so only someone with
// access to the Cloudflare account can.
import { spawnSync } from "node:child_process";
// Sets CLOUDFLARE_ENV, so --remote reaches the chosen environment's database.
import "./stage.mjs";

// Values go into SQL text, so allow only characters that can't end a string.
export const EMAIL = /^[a-z0-9._+-]+@[a-z0-9.-]+$/;

export function d1(sql, target) {
  const done = spawnSync(
    process.execPath,
    ["node_modules/wrangler/bin/wrangler.js", "d1", "execute", "AUTH_DB", target, "--json", "--command", sql],
    { encoding: "utf8" },
  );
  if (done.status !== 0) {
    console.error(done.stderr || done.stdout);
    process.exit(1);
  }
  return JSON.parse(done.stdout)[0]?.results ?? [];
}

/** The id of the company that was made for this user. */
export function personalCompany(email, target) {
  const [row] = d1(
    `SELECT o."id" AS id FROM "user" u
     JOIN "organization" o ON o."slug" = 'personal-' || u."id" WHERE u."email" = '${email}'`,
    target,
  );
  if (!row) {
    console.error("No account has that email. Sign up on the server first.");
    process.exit(1);
  }
  return row.id;
}
