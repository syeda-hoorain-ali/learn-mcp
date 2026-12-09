// The SQL for purchase-order approvals. Each function runs inside one company's
// transaction. Every change says which status it expects, so running it twice
// does no harm.
import type { Query } from "../db";
import { recordDeliveryReceived, recordPoApproved } from "../events/outbox";
import type { PoStatus } from "../inventory/orders";
import type { DeliveryLine } from "./params";

export interface RunOrder {
  po_id: number;
  po_ref: string;
  status: PoStatus;
  supplier: string;
  lead_days: number;
  total: number;
  created_by: string | null;
  run_id: string | null;
}

/** An order and what the run needs to know about it, or null if it isn't this company's. */
export async function orderForRun(query: Query, orgId: string, poId: number): Promise<RunOrder | null> {
  const [row] = await query(
    `SELECT o.po_id, o.po_ref, o.status, s.name AS supplier, s.lead_days, o.created_by, o.run_id::text AS run_id,
            (SELECT coalesce(sum(l.quantity * l.unit_cost), 0)::float8 FROM purchase_order_lines l
             WHERE l.org_id = o.org_id AND l.po_id = o.po_id) AS total
     FROM purchase_orders o JOIN suppliers s ON s.org_id = o.org_id AND s.supplier_id = o.supplier_id
     WHERE o.org_id = $1 AND o.po_id = $2::int`,
    [orgId, poId],
  );
  if (!row) return null;
  return {
    po_id: Number(row.po_id),
    po_ref: String(row.po_ref),
    status: row.status as PoStatus,
    supplier: String(row.supplier),
    lead_days: Number(row.lead_days),
    total: Number(row.total),
    created_by: row.created_by === null ? null : String(row.created_by),
    run_id: row.run_id === null ? null : String(row.run_id),
  };
}

/** Records which run looks after an order. Only the first call counts. */
export async function attachRun(query: Query, orgId: string, poId: number, runId: string): Promise<boolean> {
  const rows = await query(
    `UPDATE purchase_orders SET run_id = $3::uuid, updated_at = now()
     WHERE org_id = $1 AND po_id = $2::int AND run_id IS NULL RETURNING 1`,
    [orgId, poId, runId],
  );
  return rows.length > 0;
}

export async function setProgress(query: Query, orgId: string, poId: number, progress: string): Promise<void> {
  await query(
    `UPDATE purchase_orders SET progress = $3, updated_at = now()
     WHERE org_id = $1 AND po_id = $2::int AND status IN ('pending_approval', 'approved', 'sent')`,
    [orgId, poId, progress],
  );
}

/** Closes an order that is still on its way. One that has ended stays as it is. */
export async function endOrder(
  query: Query,
  orgId: string,
  poId: number,
  status: "refused" | "expired" | "cancelled" | "failed",
  reason: string,
): Promise<boolean> {
  const rows = await query(
    `UPDATE purchase_orders SET status = $3, reason = $4, progress = $4, updated_at = now()
     WHERE org_id = $1 AND po_id = $2::int AND status IN ('pending_approval', 'approved', 'sent') RETURNING 1`,
    [orgId, poId, status, reason],
  );
  return rows.length > 0;
}

/** pending_approval to approved, and the po.approved event, in one transaction. */
export async function approveOrder(
  query: Query,
  orgId: string,
  order: Pick<RunOrder, "po_id" | "po_ref" | "supplier" | "total">,
  approverId: string | null,
): Promise<boolean> {
  const rows = await query(
    `UPDATE purchase_orders SET status = 'approved', approved_by = $3, approved_at = now(),
            progress = 'Approved, about to go to the supplier', updated_at = now()
     WHERE org_id = $1 AND po_id = $2::int AND status = 'pending_approval' RETURNING 1`,
    [orgId, order.po_id, approverId],
  );
  if (!rows.length) return false;
  await recordPoApproved(query, orgId, approverId ?? "system", {
    poId: order.po_id, po_ref: order.po_ref, supplier: order.supplier, total: order.total,
  });
  return true;
}

/** approved to sent. */
export async function markSent(query: Query, orgId: string, poId: number, supplier: string): Promise<boolean> {
  const rows = await query(
    `UPDATE purchase_orders SET status = 'sent', sent_at = now(),
            progress = $3, updated_at = now()
     WHERE org_id = $1 AND po_id = $2::int AND status = 'approved' RETURNING 1`,
    [orgId, poId, `Sent to ${supplier}, waiting for the delivery`],
  );
  return rows.length > 0;
}

/**
 * One delivery of a sent order: a receipt movement for every unit that arrived, so
 * the stock goes up in the same transaction. With no lines, everything still
 * outstanding arrived. With lines, only those units did, never more than is still
 * outstanding on a line. When nothing is outstanding any more the order is
 * received. Otherwise it stays sent, and its progress says how much is still to
 * come. The order's row is locked first, so two deliveries can't both count the
 * same units. Returns what happened.
 */
export async function receiveOrder(
  query: Query,
  orgId: string,
  order: Pick<RunOrder, "po_id" | "po_ref" | "supplier">,
  userId: string,
  lines?: DeliveryLine[],
  deliveryId?: string,
): Promise<"complete" | "part" | "nothing"> {
  const [current] = await query(
    "SELECT status FROM purchase_orders WHERE org_id = $1 AND po_id = $2::int FOR UPDATE",
    [orgId, order.po_id],
  );
  if (current?.status !== "sent") return "nothing";
  // This delivery's id is written in the same transaction as the stock, so a retry
  // after a commit finds it and adds nothing twice. (A delivery with no id came from
  // before ids existed: it is applied as it always was.)
  if (deliveryId) {
    const fresh = await query(
      "INSERT INTO public.po_deliveries (org_id, delivery_id, po_id) VALUES ($1, $2::uuid, $3::int) ON CONFLICT DO NOTHING RETURNING delivery_id",
      [orgId, deliveryId, order.po_id],
    );
    if (!fresh.length) return "nothing";
  }
  const rows = await query(
    `SELECT l.product_id, p.sku, l.quantity::int AS quantity, l.received_qty::int AS received
     FROM purchase_order_lines l
     JOIN products p ON p.org_id = l.org_id AND p.product_id = l.product_id
     WHERE l.org_id = $1 AND l.po_id = $2::int ORDER BY l.product_id`,
    [orgId, order.po_id],
  );
  const asked = new Map<string, number>();
  for (const line of lines ?? []) asked.set(line.sku.toUpperCase(), (asked.get(line.sku.toUpperCase()) ?? 0) + line.quantity);
  let units = 0;
  let arrivedInAll = 0;
  let stillToCome = 0;
  for (const row of rows) {
    const outstanding = Number(row.quantity) - Number(row.received);
    const want = lines ? (asked.get(String(row.sku).toUpperCase()) ?? 0) : outstanding;
    const take = Math.min(want, outstanding);
    if (take > 0) {
      await query(
        `INSERT INTO stock_movements (org_id, product_id, quantity, reason, po_id, note, created_by)
         VALUES ($1, $2::int, $3::int, 'receipt', $4::int, $5, $6)`,
        [orgId, row.product_id, take, order.po_id, `Delivery for ${order.po_ref}`, userId],
      );
      await query(
        "UPDATE purchase_order_lines SET received_qty = received_qty + $4::int WHERE org_id = $1 AND po_id = $2::int AND product_id = $3::int",
        [orgId, order.po_id, row.product_id, take],
      );
    }
    units += take;
    arrivedInAll += Number(row.received) + take;
    stillToCome += outstanding - take;
  }
  if (units === 0) return "nothing";
  if (stillToCome === 0) {
    await query(
      `UPDATE purchase_orders SET status = 'received', received_at = now(),
              progress = 'Delivered and added to stock', updated_at = now()
       WHERE org_id = $1 AND po_id = $2::int AND status = 'sent'`,
      [orgId, order.po_id],
    );
  } else {
    await query(
      "UPDATE purchase_orders SET progress = $3, updated_at = now() WHERE org_id = $1 AND po_id = $2::int AND status = 'sent'",
      [orgId, order.po_id, `Part delivered: ${arrivedInAll} of ${arrivedInAll + stillToCome} units have arrived, ${stillToCome} still to come`],
    );
  }
  await recordDeliveryReceived(query, orgId, userId, {
    poId: order.po_id, po_ref: order.po_ref, supplier: order.supplier, units, receivedInAll: arrivedInAll,
  });
  return stillToCome === 0 ? "complete" : "part";
}
