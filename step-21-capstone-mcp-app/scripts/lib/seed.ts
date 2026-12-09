// Copies the demo company's sample stockroom into another company.
import type { MigrationDatabase } from "./migrate";

// Parents before children, because of the foreign keys. Only the received
// purchase order is copied: one that is waiting or sent needs an approval run,
// which a copied row doesn't have.
const TABLES: [table: string, columns: string, where?: string][] = [
  ["public.suppliers", "supplier_id, name, email, city, lead_days"],
  ["public.categories", "category_id, name"],
  ["public.products", "product_id, sku, category_id, supplier_id, name, unit_cost, reorder_point, reorder_qty, description"],
  [
    "public.purchase_orders",
    "po_id, po_ref, supplier_id, status, progress, created_at, approved_at, sent_at, received_at",
    "status = 'received'",
  ],
  [
    "public.purchase_order_lines",
    "po_id, product_id, quantity, unit_cost",
    "po_id IN (SELECT po_id FROM public.purchase_orders WHERE org_id = 'demo' AND status = 'received')",
  ],
  ["public.stock_movements", "movement_id, product_id, quantity, reason, note, moved_at"],
];

/** Returns how many rows went into each table. */
export async function seedCompany(db: MigrationDatabase, orgId: string) {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(orgId) || orgId === "demo") {
    throw new Error("That is not a company id that can be seeded.");
  }
  await db.exec("BEGIN");
  try {
    // Row-level security applies to the scripts too, so they name the company
    // they are reading or writing, just as the Worker does.
    const actAs = (id: string) => db.rows("SELECT set_config('app.tenant_id', $1, true)", [id]);
    const copied: Record<string, number> = {};
    for (const [index, [table, columns, where]] of TABLES.entries()) {
      // Set the demo rows aside while acting as demo, then add them as the company.
      await actAs("demo");
      await db.exec(`CREATE TEMP TABLE seed_${index} ON COMMIT DROP AS
        SELECT ${columns} FROM ${table} WHERE org_id = 'demo'${where ? ` AND ${where}` : ""}`);
      await actAs(orgId);
      const existing = await db.rows(`SELECT 1 FROM ${table} WHERE org_id = $1 LIMIT 1`, [orgId]);
      if (existing.length) throw new Error(`This company already has rows in ${table}.`);
      // The ids are only unique within a company, so they can be kept.
      const rows = await db.rows(
        `INSERT INTO ${table} (org_id, ${columns})
         SELECT $1, ${columns} FROM seed_${index}
         RETURNING 1`,
        [orgId],
      );
      copied[table] = rows.length;
    }
    await db.exec("COMMIT");
    return copied;
  } catch (error) {
    await db.exec("ROLLBACK");
    throw error;
  }
}
