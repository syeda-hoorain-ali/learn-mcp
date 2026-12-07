// The outbox: events as rows in the company's own database. Writing one is part
// of the transaction that saves the order. Every function here must run inside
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
    "SELECT currency, monthly_sales_target::float8 AS target FROM public.company_settings WHERE org_id = $1",
    [orgId],
  );
  return { currency: String(row?.currency ?? "PKR"), target: Number(row?.target ?? 0) };
}

/** Adds sales.threshold_reached if this month's sales have now reached the target. */
export async function checkThreshold(query: Query, orgId: string, userId: string): Promise<void> {
  await lock(query, orgId);
  const { currency, target } = await settingsOf(query, orgId);
  if (target <= 0) return;
  const [sales] = await query(
    `SELECT to_char(m.start, 'YYYY-MM') AS month, coalesce(sum(i.quantity * i.unit_price), 0)::float8 AS total
     FROM (SELECT date_trunc('month', now() AT TIME ZONE 'utc')::date AS start) m
     LEFT JOIN public.orders o ON o.org_id = $1
       AND o.order_date >= m.start AND o.order_date < (m.start + interval '1 month')
     LEFT JOIN public.order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
     GROUP BY m.start`,
    [orgId],
  );
  const month = String(sales!.month);
  const total = Number(sales!.total);
  if (total < target) return;
  // Once for each month and target. A new target may be reached again.
  await add(query, orgId, userId, "sales.threshold_reached", { month, total, threshold: target, currency }, `${month}:${target}`);
}

/** The events of one new order. */
export async function recordOrderEvents(
  query: Query,
  orgId: string,
  userId: string,
  order: { order_ref: string; order_date: string; customer: string; total: number },
): Promise<void> {
  await lock(query, orgId);
  const { currency } = await settingsOf(query, orgId);
  await add(query, orgId, userId, "order.created", {
    order_ref: order.order_ref,
    order_date: order.order_date,
    customer_name: order.customer,
    total: order.total,
    currency,
  });
  await checkThreshold(query, orgId, userId);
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
