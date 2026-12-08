// Each company's sales playbook: what its admins typed, kept in Neon as plain
// data. src/skills/ turns it into the company-playbook skill.
import { z } from "zod";
import type { Query } from "../db";
import type { Tenant } from "../tenant";
import { DEFAULT_SETTINGS } from "./settings";

// One line of text: no line breaks or other control characters.
const line = (max: number) =>
  z.string().trim().min(1).max(max).regex(/^[^\u0000-\u001f\u007f\u2028\u2029]*$/, "Use one line of plain text");

export const playbookSchema = z.object({
  monthly_revenue_target: z
    .number()
    .min(0)
    .max(999_999_999_999)
    .nullable()
    .describe("Revenue the company aims for each month, in its own currency. null for no target"),
  monthly_orders_target: z
    .number()
    .int()
    .min(0)
    .max(1_000_000)
    .nullable()
    .describe("Orders the company aims for each month. null for no target"),
  product_terms: z
    .array(z.strictObject({ term: line(40), meaning: line(200) }))
    .max(10)
    .describe("Words the company uses about its products, and what they mean"),
  sign_off_steps: z
    .array(line(200))
    .max(8)
    .describe("What must happen, in order, before a sales review is signed off"),
});
export type Playbook = z.infer<typeof playbookSchema>;

const EMPTY: Playbook = {
  monthly_revenue_target: null,
  monthly_orders_target: null,
  product_terms: [],
  sign_off_steps: [],
};

type Database = <Result>(run: (query: Query) => Promise<Result>) => Promise<Result>;

const number = (value: unknown) => (value === null ? null : Number(value));

/** The company's playbook, inside a transaction the caller already has open. */
export async function readPlaybook(query: Query, orgId: string): Promise<Playbook> {
  const [row] = await query(
    `SELECT monthly_revenue_target, monthly_orders_target, product_terms, sign_off_steps
     FROM public.company_playbooks WHERE org_id = $1`,
    [orgId],
  );
  if (!row) return EMPTY;
  return playbookSchema.parse({
    monthly_revenue_target: number(row.monthly_revenue_target),
    monthly_orders_target: number(row.monthly_orders_target),
    product_terms: row.product_terms,
    sign_off_steps: row.sign_off_steps,
  });
}

// Read from Neon every time, not from a cache: a skill's digest must match the
// file the client reads next, and an edit must show at once.
export function getPlaybook(database: Database, orgId: string) {
  return database(async (query) => {
    const playbook = await readPlaybook(query, orgId);
    const [settings] = await query("SELECT currency FROM public.company_settings WHERE org_id = $1", [orgId]);
    return { currency: String(settings?.currency ?? DEFAULT_SETTINGS.currency), playbook };
  });
}

export function updatePlaybook(
  database: Database,
  { orgId, userId }: Pick<Tenant, "orgId" | "userId">,
  changes: Partial<Playbook>,
): Promise<Playbook> {
  return database(async (query) => {
    const next = { ...(await readPlaybook(query, orgId)), ...changes };
    await query(
      `INSERT INTO public.company_playbooks
         (org_id, monthly_revenue_target, monthly_orders_target, product_terms, sign_off_steps, updated_by)
       VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6)
       ON CONFLICT (org_id) DO UPDATE SET
         monthly_revenue_target = excluded.monthly_revenue_target,
         monthly_orders_target = excluded.monthly_orders_target,
         product_terms = excluded.product_terms,
         sign_off_steps = excluded.sign_off_steps,
         updated_by = excluded.updated_by,
         updated_at = now()`,
      [
        orgId,
        next.monthly_revenue_target,
        next.monthly_orders_target,
        JSON.stringify(next.product_terms),
        JSON.stringify(next.sign_off_steps),
        userId,
      ],
    );
    return next;
  });
}
