// Copies the demo company's sample sales into another company.
import type { MigrationDatabase } from "./migrate";

// Parents before children, because of the foreign keys.
const TABLES: [table: string, columns: string][] = [
  [
    "staging.flat_sales",
    "line_id, order_ref, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity",
  ],
  ["public.customers", "customer_id, name, email, city"],
  ["public.categories", "category_id, name"],
  ["public.products", "product_id, category_id, name, list_price"],
  ["public.orders", "order_id, customer_id, order_ref, order_date"],
  ["public.order_items", "order_id, product_id, quantity, unit_price"],
];

/** Returns how many rows went into each table. */
export async function seedCompany(db: MigrationDatabase, orgId: string) {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(orgId) || orgId === "demo") {
    throw new Error("That is not a company id that can be seeded.");
  }
  await db.exec("BEGIN");
  try {
    const copied: Record<string, number> = {};
    for (const [table, columns] of TABLES) {
      const existing = await db.rows(`SELECT 1 FROM ${table} WHERE org_id = $1 LIMIT 1`, [orgId]);
      if (existing.length) throw new Error(`This company already has rows in ${table}.`);
      // The ids are only unique within a company, so they can be kept.
      const rows = await db.rows(
        `INSERT INTO ${table} (org_id, ${columns})
         SELECT $1, ${columns} FROM ${table} WHERE org_id = 'demo'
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
