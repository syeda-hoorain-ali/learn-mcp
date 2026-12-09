// Gives your own company a copy of the sample stockroom, in whichever database its
// tier uses.
//
//   npm run stock:seed -- <your-email> [--local]
//
// --local looks the account up in the local D1 database. The Neon branch is the
// one in DATABASE_OWNER_URL either way.
import { companyOf } from "./lib/company.mjs";
import { connectAsOwner, runner } from "./lib/owner.mjs";
import { seedCompany } from "./lib/seed.ts";

const args = process.argv.slice(2);
const target = args.includes("--local") ? "--local" : "--remote";
const email = args.find((a) => !a.startsWith("--"))?.toLowerCase() ?? "";
const { orgId, database } = await companyOf(email, target, "Usage: npm run stock:seed -- <your-email> [--local]");

const client = await connectAsOwner(database);
try {
  console.table(await seedCompany(runner(client), orgId));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await client.end();
}
