// Writes the tenants table in the shared database, as the owner role.
import type { MigrationDatabase } from "./migrate";

export async function setTier(db: MigrationDatabase, orgId: string, tier: "shared" | "enterprise") {
  await db.exec("BEGIN");
  try {
    // Row-level security is forced, so even the owner must name the company.
    await db.rows("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    if (tier === "shared") await db.rows("DELETE FROM public.tenants WHERE org_id = $1", [orgId]);
    else {
      await db.rows(
        `INSERT INTO public.tenants (org_id, tier, database_binding)
         VALUES ($1, 'enterprise', 'HYPERDRIVE_ENTERPRISE')
         ON CONFLICT (org_id) DO UPDATE SET tier = excluded.tier, database_binding = excluded.database_binding`,
        [orgId],
      );
    }
    await db.exec("COMMIT");
  } catch (error) {
    await db.exec("ROLLBACK");
    throw error;
  }
}
