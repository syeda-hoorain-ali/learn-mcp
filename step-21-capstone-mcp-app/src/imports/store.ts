// The SQL for imports. Each function runs inside one company's transaction.
import { recordStockLow } from "../events/outbox";
import type { Query } from "../db";
import { checkRow, type CsvRow, type ImportCount } from "./csv";

export async function createImport(
  query: Query,
  orgId: string,
  userId: string,
  importId: string,
  rows: CsvRow[],
): Promise<void> {
  // The rows are kept so a stalled import can be resumed (resumeImport).
  await query(
    `INSERT INTO imports (org_id, import_id, created_by, total_rows, csv_rows, queued_at)
     VALUES ($1, $2::uuid, $3, $4, $5::jsonb, now())`,
    [orgId, importId, userId, rows.length, JSON.stringify(rows)],
  );
}

/** Stops an import. The first reason stays. Only the user who started it matches. */
export async function refuseImport(
  query: Query,
  orgId: string,
  userId: string,
  importId: string,
  reason: string,
): Promise<void> {
  await query(
    `UPDATE imports SET refused_reason = $4
     WHERE org_id = $1 AND import_id = $2::uuid AND created_by = $3 AND refused_reason IS NULL`,
    [orgId, importId, userId, reason],
  );
}

/**
 * Holds the import's row until the transaction ends, so two messages of one
 * import, or two copies of one message, are dealt with one after the other.
 */
async function open(query: Query, orgId: string, userId: string, importId: string) {
  const [found] = await query(
    `SELECT refused_reason FROM imports
     WHERE org_id = $1 AND import_id = $2::uuid AND created_by = $3 FOR UPDATE`,
    [orgId, importId, userId],
  );
  if (!found) return "missing";
  return found.refused_reason === null ? "running" : "refused";
}

/** The rows of a message that have no result yet. */
async function unhandled(query: Query, orgId: string, importId: string, rows: CsvRow[]) {
  const done = await query(
    `SELECT row_number FROM import_rows
     WHERE org_id = $1 AND import_id = $2::uuid AND row_number = ANY($3::int[])`,
    [orgId, importId, rows.map((row) => row.n)],
  );
  const handled = new Set(done.map((row) => Number(row.row_number)));
  return rows.filter((row) => !handled.has(row.n));
}

interface Result {
  n: number;
  movementId: number | null;
  error: string | null;
}

async function record(query: Query, orgId: string, importId: string, results: Result[]) {
  if (!results.length) return;
  await query(
    `INSERT INTO import_rows (org_id, import_id, row_number, movement_id, error)
     SELECT $1, $2::uuid, n, o, e FROM unnest($3::int[], $4::bigint[], $5::text[]) AS t(n, o, e)`,
    [orgId, importId, results.map((r) => r.n), results.map((r) => r.movementId), results.map((r) => r.error)],
  );
}

const quoted = (value: string) => `"${value.length > 60 ? `${value.slice(0, 60)}…` : value}"`;

/** Finds each row's product and what is on hand now, in this company only. */
async function match(query: Query, orgId: string, counts: { n: number; count: ImportCount }[]) {
  const products = await query(
    `SELECT p.product_id AS id, p.sku, p.name, p.reorder_point,
            coalesce((SELECT sum(m.quantity) FROM stock_movements m
                      WHERE m.org_id = p.org_id AND m.product_id = p.product_id), 0)::int AS on_hand
     FROM products p WHERE p.org_id = $1 AND p.sku = ANY($2::text[])`,
    [orgId, [...new Set(counts.map((c) => c.count.sku))]],
  );
  return counts.map(({ n, count }) => {
    const product = products.find((p) => p.sku === count.sku);
    if (!product) return { n, error: `no product has the SKU ${quoted(count.sku)}` };
    return {
      n,
      count,
      productId: Number(product.id),
      name: String(product.name),
      reorderPoint: Number(product.reorder_point),
      onHand: Number(product.on_hand),
    };
  });
}

/**
 * Saves a message's rows as count movements and records the rows that can't be
 * saved. Everything happens in one transaction: after a failure nothing of the
 * message is saved, and after a success a second delivery finds every row handled.
 */
export async function saveRows(
  query: Query,
  orgId: string,
  userId: string,
  importId: string,
  rows: CsvRow[],
): Promise<"saved" | "missing" | "refused"> {
  const state = await open(query, orgId, userId, importId);
  if (state !== "running") return state;

  const failed: Result[] = [];
  const fail = (n: number, error: string) => failed.push({ n, movementId: null, error });
  const valid: { n: number; count: ImportCount }[] = [];
  for (const row of await unhandled(query, orgId, importId, rows)) {
    const checked = checkRow(row.fields);
    if ("error" in checked) fail(row.n, checked.error);
    else valid.push({ n: row.n, count: checked.count });
  }

  // A SKU counted twice in one file would count against the old stock twice, so only the first is used.
  const seen = new Set<string>();
  const good = [];
  for (const row of valid.length ? await match(query, orgId, valid) : []) {
    if ("error" in row) fail(row.n, row.error!);
    else if (seen.has(row.count.sku)) fail(row.n, `the SKU ${quoted(row.count.sku)} is counted twice; only its first row is used`);
    else if (row.count.counted_quantity === row.onHand) fail(row.n, `${quoted(row.name)} already has ${row.onHand} on hand, so nothing was recorded`);
    else {
      seen.add(row.count.sku);
      good.push(row);
    }
  }

  const results: Result[] = [...failed];
  if (good.length) {
    // The movement is the difference between the count and what is on hand now.
    const inserted = await query(
      `INSERT INTO stock_movements (org_id, product_id, quantity, reason, note, created_by)
       SELECT $1, p, q, 'count', $5, $2 FROM unnest($3::int[], $4::int[]) AS t(p, q)
       RETURNING movement_id, product_id`,
      [
        orgId,
        userId,
        good.map((g) => g.productId),
        good.map((g) => g.count.counted_quantity - g.onHand),
        `Stock count import ${importId.slice(0, 8)}`,
      ],
    );
    const ids = new Map(inserted.map((r) => [Number(r.product_id), Number(r.movement_id)]));
    results.push(...good.map((g) => ({ n: g.n, movementId: ids.get(g.productId)!, error: null })));
    // A count that takes a product to or below its reorder point raises stock.low.
    for (const g of good) {
      if (g.onHand > g.reorderPoint && g.count.counted_quantity <= g.reorderPoint) {
        await recordStockLow(query, orgId, userId, {
          sku: g.count.sku, name: g.name, productId: g.productId, onHand: g.count.counted_quantity, reorderPoint: g.reorderPoint,
        });
      }
    }
  }
  await record(query, orgId, importId, results);
  return "saved";
}

/** Marks a message's rows failed, leaving any that already have a result. */
export async function failRows(
  query: Query,
  orgId: string,
  userId: string,
  importId: string,
  rows: CsvRow[],
  reason: string,
): Promise<"failed" | "missing" | "refused"> {
  const state = await open(query, orgId, userId, importId);
  if (state !== "running") return state;
  const left = await unhandled(query, orgId, importId, rows);
  await record(query, orgId, importId, left.map(({ n }) => ({ n, movementId: null, error: reason })));
  return "failed";
}

// Keeps the answer small however many rows failed.
const REASONS_SHOWN = 10;
const ROWS_SHOWN = 10;

export interface ImportStatus {
  import_id: string;
  status: "running" | "finished" | "refused" | "stalled";
  total_rows: number;
  saved: number;
  failed: number;
  not_written: number;
  refused_reason: string | null;
  failures: { reason: string; count: number; rows: number[] }[];
  more_failure_reasons: number;
}

/**
 * Rows still unwritten this long after an import began will never be written:
 * the queue's retries, and the dead-letter queue's, end well before. The import
 * is then reported as stalled instead of "running" for ever.
 */
export const STALLED_AFTER_MINUTES = 30;

/**
 * An import of this company: the one asked for, or the latest. Only the user's
 * own, unless `anyOwner`, which is for an admin: only admins can import, and a
 * company's admins share its records.
 */
export async function importStatus(
  query: Query,
  orgId: string,
  userId: string,
  importId?: string,
  anyOwner = false,
): Promise<ImportStatus | null> {
  const [found] = await query(
    `SELECT import_id::text AS import_id, total_rows, refused_reason,
            now() - coalesce(queued_at, created_at) > make_interval(mins => $5::int) AS stalled
     FROM imports
     WHERE org_id = $1 AND ($4::boolean OR created_by = $2) AND ($3::uuid IS NULL OR import_id = $3::uuid)
     ORDER BY created_at DESC LIMIT 1`,
    [orgId, userId, importId ?? null, anyOwner, STALLED_AFTER_MINUTES],
  );
  if (!found) return null;
  const id = String(found.import_id);
  const [counts] = await query(
    `SELECT count(movement_id)::int AS saved, count(error)::int AS failed FROM import_rows
     WHERE org_id = $1 AND import_id = $2::uuid`,
    [orgId, id],
  );
  const reasons = await query(
    `SELECT error, count(*)::int AS count, (array_agg(row_number ORDER BY row_number))[1:${ROWS_SHOWN}] AS rows,
            count(*) OVER ()::int AS reasons
     FROM import_rows WHERE org_id = $1 AND import_id = $2::uuid AND error IS NOT NULL
     GROUP BY error ORDER BY count(*) DESC, min(row_number) LIMIT ${REASONS_SHOWN}`,
    [orgId, id],
  );
  const total = Number(found.total_rows);
  const saved = Number(counts?.saved ?? 0);
  const failed = Number(counts?.failed ?? 0);
  const left = total - saved - failed;
  const refused = found.refused_reason === null ? null : String(found.refused_reason);
  return {
    import_id: id,
    status: refused ? "refused" : left > 0 ? (found.stalled ? "stalled" : "running") : "finished",
    total_rows: total,
    saved,
    failed,
    not_written: left,
    refused_reason: refused,
    failures: reasons.map((r) => ({ reason: String(r.error), count: Number(r.count), rows: (r.rows as unknown[]).map(Number) })),
    more_failure_reasons: Math.max(0, Number(reasons[0]?.reasons ?? 0) - reasons.length),
  };
}

export type Resumable =
  | { outcome: "resume"; rows: CsvRow[] }
  | { outcome: "missing" | "refused" | "finished" | "running" | "not_kept" };

/**
 * The rows of a stalled import that were never written, for the user who
 * started it. The import must have been quiet for STALLED_AFTER_MINUTES, so
 * rows still on their way aren't queued twice. Queuing a row twice would do no
 * harm anyway: the consumer skips rows that already have a result.
 */
export async function resumableRows(query: Query, orgId: string, userId: string, importId: string): Promise<Resumable> {
  const [found] = await query(
    `SELECT refused_reason, csv_rows,
            now() - coalesce(queued_at, created_at) > make_interval(mins => $4::int) AS stalled
     FROM imports WHERE org_id = $1 AND import_id = $2::uuid AND created_by = $3`,
    [orgId, importId, userId, STALLED_AFTER_MINUTES],
  );
  if (!found) return { outcome: "missing" };
  if (found.refused_reason !== null) return { outcome: "refused" };
  // Imports started before the rows were kept can't be resumed.
  if (found.csv_rows === null) return { outcome: "not_kept" };
  const kept = (typeof found.csv_rows === "string" ? JSON.parse(found.csv_rows) : found.csv_rows) as CsvRow[];
  const rows = await unhandled(query, orgId, importId, kept);
  if (!rows.length) return { outcome: "finished" };
  if (!found.stalled) return { outcome: "running" };
  return { outcome: "resume", rows };
}

/** Records that an import's rows were put on the queue again, so it isn't stalled for another while. */
export async function markQueued(query: Query, orgId: string, userId: string, importId: string): Promise<void> {
  await query(
    "UPDATE imports SET queued_at = now() WHERE org_id = $1 AND import_id = $2::uuid AND created_by = $3",
    [orgId, importId, userId],
  );
}
