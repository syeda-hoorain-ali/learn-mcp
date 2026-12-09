// The outbox: events as rows in the company's own database. Writing one is part
// of the transaction that makes the change. Every function here must run inside
// the company's transaction.
import type { Query } from "../db";
import type { EventName, EventOccurrence, Payload } from "./types";

/** An event with its place in the company's list. */
export interface StoredEvent extends EventOccurrence {
  cursor: string;
}

// One writer of events per company at a time, so the numbers are handed out in
// the order the transactions commit, and a reader never skips a late one. The
// same lock the order numbers use, which a transaction may take twice.
const lock = (query: Query, orgId: string) =>
  query("SELECT pg_advisory_xact_lock(hashtextextended('orders:' || $1::text, 0))", [orgId]);

async function add<Name extends EventName>(
  query: Query,
  orgId: string,
  userId: string,
  name: Name,
  data: Payload<Name>,
  onceKey: string | null = null,
): Promise<void> {
  await query(
    `INSERT INTO public.events (org_id, event_id, seq, name, data, created_by, once_key)
     SELECT $1::text, $2::uuid, coalesce(max(seq), 0) + 1, $3::text, $4::jsonb, $5::text, $6::text
     FROM public.events WHERE org_id = $1::text
     ON CONFLICT (org_id, name, once_key) DO NOTHING`,
    [orgId, crypto.randomUUID(), name, JSON.stringify(data), userId, onceKey],
  );
}

async function settingsOf(query: Query, orgId: string) {
  const [row] = await query(
    "SELECT currency, low_stock_alerts FROM public.company_settings WHERE org_id = $1",
    [orgId],
  );
  return { currency: String(row?.currency ?? "PKR"), lowAlerts: row ? Boolean(row.low_stock_alerts) : true };
}

/** stock.low, once for a product a day, and only if the company has alerts on. */
export async function recordStockLow(
  query: Query,
  orgId: string,
  userId: string,
  low: { sku: string; name: string; productId: number; onHand: number; reorderPoint: number },
): Promise<void> {
  await lock(query, orgId);
  if (!(await settingsOf(query, orgId)).lowAlerts) return;
  const day = new Date().toISOString().slice(0, 10);
  await add(
    query, orgId, userId, "stock.low",
    { sku: low.sku, name: low.name, on_hand: low.onHand, reorder_point: low.reorderPoint },
    `${low.productId}:${day}`,
  );
}

/** po.approved, once for an order. */
export async function recordPoApproved(
  query: Query,
  orgId: string,
  userId: string,
  order: { poId: number; po_ref: string; supplier: string; total: number },
): Promise<void> {
  await lock(query, orgId);
  const { currency } = await settingsOf(query, orgId);
  await add(
    query, orgId, userId, "po.approved",
    { po_ref: order.po_ref, supplier_name: order.supplier, total: order.total, currency },
    String(order.poId),
  );
}

/** delivery.received, once for each delivery of an order (keyed by how many units had arrived in all). */
export async function recordDeliveryReceived(
  query: Query,
  orgId: string,
  userId: string,
  delivery: { poId: number; po_ref: string; supplier: string; units: number; receivedInAll: number },
): Promise<void> {
  await lock(query, orgId);
  await add(
    query, orgId, userId, "delivery.received",
    { po_ref: delivery.po_ref, supplier_name: delivery.supplier, units: delivery.units },
    `${delivery.poId}:${delivery.receivedInAll}`,
  );
}

const COLUMNS = `event_id::text AS event_id, seq::text AS seq, name, data,
  to_char(occurred_at AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at`;

const toEvent = (row: Record<string, unknown>): StoredEvent => ({
  eventId: String(row.event_id),
  name: row.name as EventName,
  timestamp: String(row.at),
  data: (typeof row.data === "string" ? JSON.parse(row.data) : row.data) as Record<string, unknown>,
  cursor: String(row.seq),
});

// A cursor is the number of the last event seen.
export const CURSOR = /^(0|[1-9][0-9]{0,17})$/;

/** The cursor that means "everything up to now has been seen". */
export async function latestCursor(query: Query, orgId: string): Promise<string> {
  const [row] = await query("SELECT coalesce(max(seq), 0)::text AS seq FROM public.events WHERE org_id = $1", [orgId]);
  return String(row!.seq);
}

export interface Page {
  events: StoredEvent[];
  /** Where to continue from. */
  cursor: string;
  /** More are waiting right now. */
  hasMore: boolean;
  /** Older events than maxAgeMs allows were passed over. */
  truncated: boolean;
}

/** The events after a cursor, oldest first. */
export async function eventsAfter(
  query: Query,
  orgId: string,
  { name, cursor, limit, maxAgeMs }: { name?: EventName; cursor: string; limit: number; maxAgeMs?: number },
): Promise<Page> {
  const since = maxAgeMs === undefined ? null : new Date(Date.now() - maxAgeMs).toISOString();
  // Read first: anything saved while the next query runs is left for next time.
  const end = await latestCursor(query, orgId);
  const rows = await query(
    `SELECT ${COLUMNS} FROM public.events
     WHERE org_id = $1 AND seq > $2::bigint AND seq <= $3::bigint
       AND ($4::text IS NULL OR name = $4::text)
       AND ($5::timestamptz IS NULL OR occurred_at >= $5::timestamptz)
     ORDER BY seq LIMIT $6`,
    [orgId, cursor, end, name ?? null, since, limit + 1],
  );
  let truncated = false;
  if (since) {
    const [old] = await query(
      `SELECT 1 AS one FROM public.events
       WHERE org_id = $1 AND seq > $2::bigint AND ($3::text IS NULL OR name = $3::text)
         AND occurred_at < $4::timestamptz LIMIT 1`,
      [orgId, cursor, name ?? null, since],
    );
    truncated = Boolean(old);
  }
  const hasMore = rows.length > limit;
  const events = rows.slice(0, limit).map(toEvent);
  // With nothing more waiting, skip past events of other names too. Never go back.
  const done = BigInt(end) > BigInt(cursor) ? end : cursor;
  return { events, cursor: hasMore ? events.at(-1)!.cursor : done, hasMore, truncated };
}

/** The latest events, newest first. */
export async function recentEvents(
  query: Query,
  orgId: string,
  name: EventName | undefined,
  limit: number,
): Promise<StoredEvent[]> {
  const rows = await query(
    `SELECT ${COLUMNS} FROM public.events WHERE org_id = $1 AND ($2::text IS NULL OR name = $2::text)
     ORDER BY seq DESC LIMIT $3`,
    [orgId, name ?? null, limit],
  );
  return rows.map(toEvent);
}

export async function eventById(query: Query, orgId: string, eventId: string): Promise<StoredEvent | null> {
  const [row] = await query(`SELECT ${COLUMNS} FROM public.events WHERE org_id = $1 AND event_id = $2::uuid`, [
    orgId,
    eventId,
  ]);
  return row ? toEvent(row) : null;
}

/** Events no delivery has been queued for yet, oldest first. */
export async function unpublished(query: Query, orgId: string, limit: number): Promise<StoredEvent[]> {
  const rows = await query(
    `SELECT ${COLUMNS} FROM public.events WHERE org_id = $1 AND published_at IS NULL ORDER BY seq LIMIT $2`,
    [orgId, limit],
  );
  return rows.map(toEvent);
}

export async function markPublished(query: Query, orgId: string, eventIds: string[]): Promise<void> {
  await query(
    "UPDATE public.events SET published_at = now() WHERE org_id = $1 AND event_id = ANY($2::uuid[]) AND published_at IS NULL",
    [orgId, eventIds],
  );
}
