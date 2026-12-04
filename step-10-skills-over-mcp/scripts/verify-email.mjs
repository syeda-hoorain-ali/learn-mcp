// Marks a test account's email as verified. The server sends no email, and only
// a verified email can accept an invitation. Use it only for your own test
// accounts.
//
//   npm run member:verify -- <email> [--local]
import { d1, EMAIL } from "./lib/d1.mjs";

const args = process.argv.slice(2);
const target = args.includes("--local") ? "--local" : "--remote";
const email = args.find((a) => !a.startsWith("--"))?.toLowerCase() ?? "";
if (!EMAIL.test(email)) {
  console.error("Usage: npm run member:verify -- <email> [--local]");
  process.exit(1);
}
const rows = d1(`UPDATE "user" SET "emailVerified" = 1 WHERE "email" = '${email}' RETURNING "id"`, target);
console.log(rows.length ? "Marked as verified." : "No account has that email. Sign up on the server first.");
