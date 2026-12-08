// The SQL for reports. Each function runs inside one company's transaction.
// Every change says which status it expects, so running it twice does no harm.
import type { Query } from "../db";
import type { Line, Summary } from "./summary";

export const STATUSES = [
  "awaiting_confirmation",
  "running",
  "awaiting_approval",
  "published",
  "refused",
  "expired",
  "failed",
  "cancelled",
] as const;
export type Status = (typeof STATUSES)[number];

export interface Report {
  report_id: string;
  created_by: string;
  year: number;
  /** The last year covered, or null for a one-year report. */
  to_year: number | null;
  created_at: string;
  updated_at: string;
  status: Status;
  progress: string;
  summary: Summary | null;
  reason: string | null;
}

/** How many orders the company has in these years. */
export async function countOrders(query: Query, orgId: string, from: number, to: number): Promise<number> {
  const [found] = await query(
    `SELECT count(*)::int AS orders FROM orders
     WHERE org_id = $1 AND order_date >= make_date($2, 1, 1) AND order_date < make_date($3 + 1, 1, 1)`,
    [orgId, from, to],
  );
  return Number(found!.orders);
}

/**
 * This user's report for these years that is still being built or waiting for
 * its starter to confirm, if any. One that is ready and waits for approval is
 * not returned: asking again after that means the user wants a fresh one. Takes a lock
 * first, so two calls at once can't both find none and each start one.
 */
export async function openReportFor(
  query: Query,
  orgId: string,
  userId: string,
  year: number,
  toYear: number | null,
): Promise<string | null> {
  await query("SELECT pg_advisory_xact_lock(hashtextextended('reports:' || $1::text || ':' || $2::text, 0))", [orgId, userId]);
  const [found] = await query(
    `SELECT report_id::text FROM reports
     WHERE org_id = $1 AND created_by = $2 AND year = $3 AND to_year IS NOT DISTINCT FROM $4::int
       AND status IN ('awaiting_confirmation', 'running')
     ORDER BY created_at DESC LIMIT 1`,
    [orgId, userId, year, toYear],
  );
  return found ? String(found.report_id) : null;
}

/** Records a report. With `question`, it waits for its starter to confirm it. */
export async function createReport(
  query: Query,
  orgId: string,
  userId: string,
  reportId: string,
  year: number,
  { toYear, question }: { toYear?: number; question?: string } = {},
): Promise<void> {
  await query(
    `INSERT INTO reports (org_id, report_id, created_by, year, to_year, status, progress)
     VALUES ($1, $2::uuid, $3, $4, $5, $6, $7)`,
    [
      orgId,
      reportId,
      userId,
      year,
      toYear ?? null,
      question ? "awaiting_confirmation" : "running",
      question ?? "Waiting to start",
    ],
  );
}

const time = (column: string) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS ${column}`;

/**
 * One report of this company, or the latest one. With `ownedBy`, only that
 * user's reports match.
 */
export async function findReport(
  query: Query,
  orgId: string,
  { reportId, ownedBy }: { reportId?: string; ownedBy?: string },
): Promise<Report | null> {
  const [found] = await query(
    `SELECT report_id::text, created_by, year, to_year, status, progress, summary, reason,
            ${time("created_at")}, ${time("updated_at")}
     FROM reports
     WHERE org_id = $1 AND ($2::uuid IS NULL OR report_id = $2::uuid) AND ($3::text IS NULL OR created_by = $3)
     ORDER BY reports.created_at DESC LIMIT 1`,
    [orgId, reportId ?? null, ownedBy ?? null],
  );
  return (found as unknown as Report | undefined) ?? null;
}

/** The newest order now. The report stops there, so later orders can't shift its pages. */
export async function newestOrder(query: Query, orgId: string): Promise<number> {
  const [found] = await query("SELECT coalesce(max(order_id), 0)::int AS id FROM orders WHERE org_id = $1", [orgId]);
  return Number(found!.id);
}

/** The lines of the next orders of these years, after the order `after`. */
export async function orderPage(
  query: Query,
  orgId: string,
  { year, toYear = year, after, upTo, size }: { year: number; toYear?: number; after: number; upTo: number; size: number },
): Promise<Line[]> {
  const rows = await query(
    `WITH page AS (
       SELECT order_id, customer_id, order_date FROM orders
       WHERE org_id = $1 AND order_date >= make_date($2, 1, 1) AND order_date < make_date($6 + 1, 1, 1)
         AND order_id > $3 AND order_id <= $4
       ORDER BY order_id LIMIT $5)
     SELECT o.order_id::int, to_char(o.order_date, 'YYYY-MM') AS month, c.customer_id::int, c.name AS customer,
            p.product_id::int, p.name AS product, coalesce(i.quantity, 0)::int AS quantity,
            coalesce(round(i.quantity * i.unit_price * 100), 0)::float8 AS cents
     FROM page o
     JOIN customers c ON c.org_id = $1 AND c.customer_id = o.customer_id
     LEFT JOIN order_items i ON i.org_id = $1 AND i.order_id = o.order_id
     LEFT JOIN products p ON p.org_id = $1 AND p.product_id = i.product_id
     ORDER BY o.order_id`,
    [orgId, year, after, upTo, size, toYear],
  );
  return rows as unknown as Line[];
}

export async function setProgress(query: Query, orgId: string, reportId: string, progress: string): Promise<void> {
  await query("UPDATE reports SET progress = $3, updated_at = now() WHERE org_id = $1 AND report_id = $2::uuid AND status = 'running'", [
    orgId,
    reportId,
    progress,
  ]);
}

export async function saveSummary(query: Query, orgId: string, reportId: string, summary: Summary): Promise<void> {
  await query(
    `UPDATE reports SET status = 'awaiting_approval', summary = $3::jsonb, updated_at = now(),
            progress = 'Waiting for a company admin to approve it'
     WHERE org_id = $1 AND report_id = $2::uuid AND status = 'running'`,
    [orgId, reportId, JSON.stringify(summary)],
  );
}

export async function publish(query: Query, orgId: string, reportId: string, approverId: string): Promise<void> {
  await query(
    `UPDATE reports SET status = 'published', approved_by = $3, published_at = now(), updated_at = now(), progress = 'Published'
     WHERE org_id = $1 AND report_id = $2::uuid AND status = 'awaiting_approval'`,
    [orgId, reportId, approverId],
  );
}

export async function confirmReport(query: Query, orgId: string, reportId: string): Promise<void> {
  await query(
    `UPDATE reports SET status = 'running', progress = 'Confirmed', updated_at = now()
     WHERE org_id = $1 AND report_id = $2::uuid AND status = 'awaiting_confirmation'`,
    [orgId, reportId],
  );
}

/**
 * Ends a report that will not be published, and says whether it did. A report
 * that has already ended stays as it is.
 */
export async function endReport(
  query: Query,
  orgId: string,
  reportId: string,
  status: "refused" | "expired" | "failed" | "cancelled",
  reason: string,
): Promise<boolean> {
  const changed = await query(
    `UPDATE reports SET status = $3, reason = $4, progress = 'Ended without being published', updated_at = now()
     WHERE org_id = $1 AND report_id = $2::uuid AND status IN ('awaiting_confirmation', 'running', 'awaiting_approval')
     RETURNING 1`,
    [orgId, reportId, status, reason],
  );
  return changed.length > 0;
}
