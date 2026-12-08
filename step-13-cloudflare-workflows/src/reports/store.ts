// The SQL for reports. Each function runs inside one company's transaction.
// Every change says which status it expects, so running it twice does no harm.
import type { Query } from "../db";
import type { Line, Summary } from "./summary";

export const STATUSES = ["running", "awaiting_approval", "published", "refused", "expired", "failed"] as const;
export type Status = (typeof STATUSES)[number];

export interface Report {
  report_id: string;
  created_by: string;
  year: number;
  status: Status;
  progress: string;
  summary: Summary | null;
  reason: string | null;
  created_at: string;
}

/**
 * This user's report for this year that is still being built, if any. One that
 * is ready and waits for approval is not returned: asking again after that means
 * the user wants a fresh one. Takes a lock first, so two calls at once can't both
 * find none and each start one.
 */
export async function openReportFor(query: Query, orgId: string, userId: string, year: number): Promise<string | null> {
  await query("SELECT pg_advisory_xact_lock(hashtextextended('reports:' || $1::text || ':' || $2::text, 0))", [orgId, userId]);
  const [found] = await query(
    `SELECT report_id::text FROM reports
     WHERE org_id = $1 AND created_by = $2 AND year = $3 AND status = 'running'
     ORDER BY created_at DESC LIMIT 1`,
    [orgId, userId, year],
  );
  return found ? String(found.report_id) : null;
}

export async function createReport(
  query: Query,
  orgId: string,
  userId: string,
  reportId: string,
  year: number,
): Promise<void> {
  await query("INSERT INTO reports (org_id, report_id, created_by, year) VALUES ($1, $2::uuid, $3, $4)", [
    orgId,
    reportId,
    userId,
    year,
  ]);
}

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
    `SELECT report_id::text, created_by, year, status, progress, summary, reason,
            to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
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

/** The lines of the next orders of a year, after the order `after`. */
export async function orderPage(
  query: Query,
  orgId: string,
  { year, after, upTo, size }: { year: number; after: number; upTo: number; size: number },
): Promise<Line[]> {
  const rows = await query(
    `WITH page AS (
       SELECT order_id, customer_id, order_date FROM orders
       WHERE org_id = $1 AND order_date >= make_date($2, 1, 1) AND order_date < make_date($2 + 1, 1, 1)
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
    [orgId, year, after, upTo, size],
  );
  return rows as unknown as Line[];
}

export async function setProgress(query: Query, orgId: string, reportId: string, progress: string): Promise<void> {
  await query("UPDATE reports SET progress = $3 WHERE org_id = $1 AND report_id = $2::uuid AND status = 'running'", [
    orgId,
    reportId,
    progress,
  ]);
}

export async function saveSummary(query: Query, orgId: string, reportId: string, summary: Summary): Promise<void> {
  await query(
    `UPDATE reports SET status = 'awaiting_approval', summary = $3::jsonb,
            progress = 'Waiting for a company admin to approve it'
     WHERE org_id = $1 AND report_id = $2::uuid AND status = 'running'`,
    [orgId, reportId, JSON.stringify(summary)],
  );
}

export async function publish(query: Query, orgId: string, reportId: string, approverId: string): Promise<void> {
  await query(
    `UPDATE reports SET status = 'published', approved_by = $3, published_at = now(), progress = 'Published'
     WHERE org_id = $1 AND report_id = $2::uuid AND status = 'awaiting_approval'`,
    [orgId, reportId, approverId],
  );
}

/** Ends a report that will not be published. A report that has already ended stays as it is. */
export async function endReport(
  query: Query,
  orgId: string,
  reportId: string,
  status: "refused" | "expired" | "failed",
  reason: string,
): Promise<void> {
  await query(
    `UPDATE reports SET status = $3, reason = $4, progress = 'Ended without being published'
     WHERE org_id = $1 AND report_id = $2::uuid AND status IN ('running', 'awaiting_approval')`,
    [orgId, reportId, status, reason],
  );
}
