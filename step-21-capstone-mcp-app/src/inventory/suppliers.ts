// The company's suppliers, with how many products each one supplies and how many
// purchase orders are still open with them. RLS keeps it to the signed-in company,
// and the org_id in every condition is a second check.
import type { Query } from "../db";

export interface SupplierRow {
  name: string;
  email: string;
  city: string;
  lead_days: number;
  products: number;
  open_orders: number;
}

const OPEN = "('pending_approval', 'approved', 'sent')";

/** Suppliers by name, optionally those whose name or city contains some text. */
export async function listSuppliers(query: Query, orgId: string, text: string | undefined, limit: number): Promise<SupplierRow[]> {
  const rows = await query(
    `SELECT s.name, s.email, s.city, s.lead_days,
            (SELECT count(*) FROM products p WHERE p.org_id = s.org_id AND p.supplier_id = s.supplier_id)::int AS products,
            (SELECT count(*) FROM purchase_orders o
              WHERE o.org_id = s.org_id AND o.supplier_id = s.supplier_id AND o.status IN ${OPEN})::int AS open_orders
     FROM suppliers s
     WHERE s.org_id = $1
       AND ($2::text IS NULL OR s.name ILIKE '%' || $2 || '%' OR s.city ILIKE '%' || $2 || '%')
     ORDER BY s.name
     LIMIT $3::int`,
    [orgId, text ?? null, limit],
  );
  return rows.map((r) => ({
    name: String(r.name),
    email: String(r.email),
    city: String(r.city),
    lead_days: Number(r.lead_days),
    products: Number(r.products),
    open_orders: Number(r.open_orders),
  }));
}
