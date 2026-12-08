// Each company's own settings. Neon holds the truth, and Workers KV keeps a copy
// under the company's key.
import { z } from "zod";
import type { Query } from "../db";
import type { Tenant } from "../tenant";
import { tenantKey } from "../tenancy/names";

export const settingsSchema = z.object({
  currency: z.string().max(3).regex(/^[A-Z]{3}$/).describe("ISO 4217 currency code, such as PKR"),
  fiscal_year_start_month: z.number().int().min(1).max(12).describe("1 is January"),
  sales_threshold: z.number().min(0).max(999_999_999_999).describe("Sales amount the company treats as large"),
  monthly_sales_target: z
    .number()
    .min(0)
    .max(999_999_999_999)
    .describe("Sales in one month that raise the sales.threshold_reached event. 0 means no target"),
});
export type Settings = z.infer<typeof settingsSchema>;

export const DEFAULT_SETTINGS: Settings = {
  currency: "PKR",
  fiscal_year_start_month: 7,
  sales_threshold: 100_000,
  monthly_sales_target: 0,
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
    `SELECT currency, fiscal_year_start_month, sales_threshold, monthly_sales_target
     FROM public.company_settings WHERE org_id = $1`,
    [orgId],
  );
  if (!row) return DEFAULT_SETTINGS;
  return settingsSchema.parse({
    currency: row.currency,
    fiscal_year_start_month: Number(row.fiscal_year_start_month),
    sales_threshold: Number(row.sales_threshold),
    monthly_sales_target: Number(row.monthly_sales_target),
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
         (org_id, currency, fiscal_year_start_month, sales_threshold, updated_by, monthly_sales_target)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (org_id) DO UPDATE SET
         currency = excluded.currency,
         fiscal_year_start_month = excluded.fiscal_year_start_month,
         sales_threshold = excluded.sales_threshold,
         monthly_sales_target = excluded.monthly_sales_target,
         updated_by = excluded.updated_by,
         updated_at = now()`,
      [
        tenant.orgId, next.currency, next.fiscal_year_start_month, next.sales_threshold, tenant.userId,
        next.monthly_sales_target,
      ],
    );
    return next;
  });
  // The new values replace the copy, so the next read here has them without
  // going to the database.
  await cache.put(tenantKey(tenant, "settings"), JSON.stringify(saved), { expirationTtl: CACHE_SECONDS });
  return saved;
}

/** Only the amount the company treats as a large sale, or null if it can't be read. */
export async function readLargeSale(query: Query, orgId: string): Promise<number | null> {
  const [row] = await query("SELECT sales_threshold FROM public.company_settings WHERE org_id = $1", [orgId]);
  const amount = Number(row ? row.sales_threshold : DEFAULT_SETTINGS.sales_threshold);
  return Number.isFinite(amount) ? amount : null;
}
