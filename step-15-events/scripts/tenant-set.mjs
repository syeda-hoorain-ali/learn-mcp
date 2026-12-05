// Moves a user's own company to a tier. Only the server's owner can: the Worker
// has no right to write the tenants table. It doesn't move existing data, so
// seed the company again afterwards.
//
//   npm run tenant:set -- <email> shared|enterprise [--local]
import { DATABASES } from "./lib/databases.mjs";
import { EMAIL, personalCompany } from "./lib/d1.mjs";
import { connectAsOwner, runner } from "./lib/owner.mjs";
import { setTier } from "./lib/tier.ts";

const args = process.argv.slice(2);
const target = args.includes("--local") ? "--local" : "--remote";
const [rawEmail, tier] = args.filter((a) => !a.startsWith("--"));
const email = rawEmail?.toLowerCase() ?? "";
if (!EMAIL.test(email) || !["shared", "enterprise"].includes(tier)) {
  console.error("Usage: npm run tenant:set -- <email> shared|enterprise [--local]");
  process.exit(1);
}

const orgId = personalCompany(email, target);
const client = await connectAsOwner(DATABASES[0]);
try {
  await setTier(runner(client), orgId, tier);
  console.log(`That company is now on the ${tier} tier.`);
} finally {
  await client.end();
}
