// Gives your own company a copy of the sample sales, in whichever database its
// tier uses.
//
//   npm run sales:seed -- <your-email> [--local]
//
// --local looks the account up in the local D1 database. The Neon branch is the
// one in DATABASE_OWNER_URL either way.
import { byBinding, DATABASES } from "./lib/databases.mjs";
import { EMAIL, personalCompany } from "./lib/d1.mjs";
import { connectAsOwner, runner } from "./lib/owner.mjs";
import { seedCompany } from "./lib/seed.ts";

const args = process.argv.slice(2);
const target = args.includes("--local") ? "--local" : "--remote";
const email = args.find((a) => !a.startsWith("--"))?.toLowerCase() ?? "";
if (!EMAIL.test(email)) {
  console.error("Usage: npm run sales:seed -- <your-email> [--local]");
  process.exit(1);
}
const orgId = personalCompany(email, target);

const shared = await connectAsOwner(DATABASES[0]);
let binding;
try {
  await shared.query("BEGIN");
  await shared.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
  const found = await shared.query("SELECT database_binding FROM public.tenants WHERE org_id = $1", [orgId]);
  binding = found.rows[0]?.database_binding ?? DATABASES[0].binding;
  await shared.query("COMMIT");
} finally {
  await shared.end();
}

const client = await connectAsOwner(byBinding(binding));
try {
  console.table(await seedCompany(runner(client), orgId));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await client.end();
}
