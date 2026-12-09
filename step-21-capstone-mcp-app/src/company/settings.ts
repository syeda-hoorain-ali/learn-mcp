// Each company's own settings. Neon holds the truth, and Workers KV keeps a copy
// under the company's key.
import { z } from "zod";
import type { Query } from "../db";
import type { Tenant } from "../tenant";
import { tenantKey } from "../tenancy/names";

export const settingsSchema = z.object({
  currency: z.string().max(3).regex(/^[A-Z]{3}$/).describe("ISO 4217 currency code, such as PKR"),
  approval_threshold: z
    .number()
    .min(0)
    .max(999_999_999_999)
    .describe("A purchase order worth this much or more needs a manager's approval. 0 means every order does"),
  low_stock_alerts: z.boolean().describe("Whether a product falling to its reorder point raises a stock.low event"),
});
export type Settings = z.infer<typeof settingsSchema>;

export const DEFAULT_SETTINGS: Settings = {
  currency: "PKR",
  // Nobody has chosen an amount yet, so every order waits for a manager until one does.
  approval_threshold: 0,
  low_stock_alerts: true,
};

type Database = <Result>(run: (query: Query) => Promise<Result>) => Promise<Result>;

export interface SettingsStore {
  tenant: Pick<Tenant, "orgId" | "userId">;
  database: Database;
  cache: KVNamespace;
}

// A copy never lives longer than this (Workers KV's shortest), even if writing
// the new one failed, or a read that began before a change wrote the old values
// back just after it. KV itself takes up to a minute to show a change in every
// location, so a change is seen everywhere within about a minute either way.
const CACHE_SECONDS = 60;

/** The company's settings, inside a transaction the caller already has open. */
export async function readSettings(query: Query, orgId: string): Promise<Settings> {
  const [row] = await query(
    `SELECT currency, approval_threshold, low_stock_alerts
     FROM public.company_settings WHERE org_id = $1`,
    [orgId],
  );
  if (!row) return DEFAULT_SETTINGS;
  return settingsSchema.parse({
    currency: row.currency,
    approval_threshold: Number(row.approval_threshold),
    low_stock_alerts: Boolean(row.low_stock_alerts),
  });
}

export async function getSettings({ tenant, database, cache }: SettingsStore): Promise<Settings> {
  const key = tenantKey(tenant, "settings");
  const cached = settingsSchema.safeParse(await cache.get(key, "json"));
  if (cached.success) return cached.data;
  const settings = await database((query) => readSettings(query, tenant.orgId));
  await cache.put(key, JSON.stringify(settings), { expirationTtl: CACHE_SECONDS });
  return settings;
}

export async function updateSettings(
  { tenant, database, cache }: SettingsStore,
  changes: Partial<Settings>,
): Promise<Settings> {
  const saved = await database(async (query) => {
    // Read from the database, never the cache, so an old copy isn't written back.
    const next = { ...(await readSettings(query, tenant.orgId)), ...changes };
    await query(
      `INSERT INTO public.company_settings
         (org_id, currency, approval_threshold, low_stock_alerts, updated_by)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (org_id) DO UPDATE SET
         currency = excluded.currency,
         approval_threshold = excluded.approval_threshold,
         low_stock_alerts = excluded.low_stock_alerts,
         updated_by = excluded.updated_by,
         updated_at = now()`,
      [tenant.orgId, next.currency, next.approval_threshold, next.low_stock_alerts, tenant.userId],
    );
    return next;
  });
  // The new values replace the copy, so the next read here has them without
  // going to the database.
  await cache.put(tenantKey(tenant, "settings"), JSON.stringify(saved), { expirationTtl: CACHE_SECONDS });
  return saved;
}

/** Only the approval amount, or the default if the company has no row. */
export async function readApprovalThreshold(query: Query, orgId: string): Promise<number> {
  const [row] = await query("SELECT approval_threshold FROM public.company_settings WHERE org_id = $1", [orgId]);
  const amount = Number(row ? row.approval_threshold : DEFAULT_SETTINGS.approval_threshold);
  return Number.isFinite(amount) ? amount : DEFAULT_SETTINGS.approval_threshold;
}
