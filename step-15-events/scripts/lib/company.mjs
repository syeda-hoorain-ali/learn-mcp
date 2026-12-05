// Finds the company behind an email, and which database holds its data.
import { byBinding, DATABASES } from "./databases.mjs";
import { EMAIL, personalCompany } from "./d1.mjs";
import { connectAsOwner } from "./owner.mjs";

export async function companyOf(email, target, usage) {
  if (!EMAIL.test(email)) {
    console.error(usage);
    process.exit(1);
  }
  const orgId = personalCompany(email, target);
  const shared = await connectAsOwner(DATABASES[0]);
  try {
    await shared.query("BEGIN");
    await shared.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const found = await shared.query("SELECT database_binding FROM public.tenants WHERE org_id = $1", [orgId]);
    await shared.query("COMMIT");
    return { orgId, database: byBinding(found.rows[0]?.database_binding ?? DATABASES[0].binding) };
  } finally {
    await shared.end();
  }
}
