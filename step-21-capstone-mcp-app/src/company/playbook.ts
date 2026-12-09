// Each company's reorder playbook: what its admins typed, kept in Neon as plain
// data. src/skills/ turns it into the company-playbook skill.
import { z } from "zod";
import type { Query } from "../db";
import type { Tenant } from "../tenant";
import { DEFAULT_SETTINGS } from "./settings";

// One line of text: no line breaks or other control characters.
const line = (max: number) =>
  z.string().trim().min(1).max(max).regex(/^[^\u0000-\u001f\u007f\u2028\u2029]*$/, "Use one line of plain text");

export const playbookSchema = z.object({
  weekly_reorder_budget: z
    .number()
    .min(0)
    .max(999_999_999_999)
    .nullable()
    .describe("The most the company wants to spend on purchase orders in one week, in its own currency. null for no limit"),
  max_open_orders: z
    .number()
    .int()
    .min(0)
    .max(1_000_000)
    .nullable()
    .describe("The most purchase orders the company wants open at once. null for no limit"),
  supplier_notes: z
    .array(z.strictObject({ supplier: line(60), note: line(200) }))
    .max(10)
    .describe("What to remember when ordering from a supplier, such as its delivery days or minimum order"),
  approval_steps: z
    .array(line(200))
    .max(8)
    .describe("What must happen, in order, before a purchase order is approved"),
});
export type Playbook = z.infer<typeof playbookSchema>;

const EMPTY: Playbook = {
  weekly_reorder_budget: null,
  max_open_orders: null,
  supplier_notes: [],
  approval_steps: [],
};

type Database = <Result>(run: (query: Query) => Promise<Result>) => Promise<Result>;

const number = (value: unknown) => (value === null ? null : Number(value));

/** The company's playbook, inside a transaction the caller already has open. */
export async function readPlaybook(query: Query, orgId: string): Promise<Playbook> {
  const [row] = await query(
    `SELECT weekly_reorder_budget, max_open_orders, supplier_notes, approval_steps
     FROM public.company_playbooks WHERE org_id = $1`,
    [orgId],
  );
  if (!row) return EMPTY;
  return playbookSchema.parse({
    weekly_reorder_budget: number(row.weekly_reorder_budget),
    max_open_orders: number(row.max_open_orders),
    supplier_notes: row.supplier_notes,
    approval_steps: row.approval_steps,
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
         (org_id, weekly_reorder_budget, max_open_orders, supplier_notes, approval_steps, updated_by)
       VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6)
       ON CONFLICT (org_id) DO UPDATE SET
         weekly_reorder_budget = excluded.weekly_reorder_budget,
         max_open_orders = excluded.max_open_orders,
         supplier_notes = excluded.supplier_notes,
         approval_steps = excluded.approval_steps,
         updated_by = excluded.updated_by,
         updated_at = now()`,
      [
        orgId,
        next.weekly_reorder_budget,
        next.max_open_orders,
        JSON.stringify(next.supplier_notes),
        JSON.stringify(next.approval_steps),
        userId,
      ],
    );
    return next;
  });
}
