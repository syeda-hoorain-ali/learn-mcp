// One company's plan and its use this month, in one Durable Object named from the
// company alone (org:<orgId>:usage). Every member's calls count here, and one
// company's use never touches another's. The object handles one request at a
// time, so "is there room? then count it" can't be split by a call arriving at
// the same moment: twenty calls at once still stop exactly at the limit.
//
// Neon holds the plan (the webhook writes it there first) and this object keeps
// a copy, so the check on every call needs no database query.
import { DurableObject } from "cloudflare:workers";
import { METERS, PLAN_IDS, PLANS, type Meter, type PlanId } from "../billing/plans";
import { tenantObjectName } from "../tenancy/names";

export type Amounts = Partial<Record<Meter, number>>;

export interface Usage {
  plan: PlanId;
  /** The month counted, as YYYY-MM in UTC. */
  month: string;
  used: Record<Meter, number>;
  /** When the counts start again: the first moment of next month, UTC. */
  resetsAt: string;
}

export type Reservation =
  | { allowed: true; usage: Usage }
  | { allowed: false; meter: Meter; needed: number; usage: Usage };

const zero = (): Record<Meter, number> => Object.fromEntries(METERS.map((meter) => [meter, 0])) as Record<Meter, number>;

export function monthOf(now: Date): string {
  return now.toISOString().slice(0, 7);
}

function nextMonth(month: string): string {
  const [year, m] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(year, m, 1)).toISOString();
}

interface PlanCopy {
  plan: PlanId;
  /** When Stripe made the change, so an older copy never replaces a newer one. */
  changedAt: string;
}

export class CompanyUsage extends DurableObject<Env> {
  /** This month's use and the plan it is measured against. */
  usage(now = new Date()): Usage {
    const month = monthOf(now);
    const stored = this.ctx.storage.kv.get<{ month: string; used: Record<Meter, number> }>("usage");
    // A new month starts from nothing: no job has to reset the counts.
    const used = stored?.month === month ? { ...zero(), ...stored.used } : zero();
    return { plan: this.plan(), month, used, resetsAt: nextMonth(month) };
  }

  /**
   * Counts these amounts if every one fits in the plan's monthly limit, and
   * counts nothing if any one doesn't. A refused call isn't counted.
   */
  reserve(amounts: Amounts, now = new Date()): Reservation {
    const usage = this.usage(now);
    const limits = PLANS[usage.plan].limits;
    for (const meter of METERS) {
      const needed = amounts[meter] ?? 0;
      if (needed > 0 && usage.used[meter] + needed > limits[meter]) return { allowed: false, meter, needed, usage };
    }
    for (const meter of METERS) usage.used[meter] += amounts[meter] ?? 0;
    this.ctx.storage.kv.put("usage", { month: usage.month, used: usage.used });
    return { allowed: true, usage };
  }

  /**
   * Gives back what a call reserved when it did no work: it failed, or it only
   * asked the user to confirm. Only within the month it was counted in.
   */
  release(amounts: Amounts, month: string): void {
    const usage = this.usage();
    if (usage.month !== month) return;
    for (const meter of METERS) usage.used[meter] = Math.max(0, usage.used[meter] - (amounts[meter] ?? 0));
    this.ctx.storage.kv.put("usage", { month: usage.month, used: usage.used });
  }

  /** True while this month's use of a meter is within the plan, as background work checks before it acts. */
  within(meter: Meter): boolean {
    const usage = this.usage();
    return usage.used[meter] <= PLANS[usage.plan].limits[meter];
  }

  /** Called by the webhook after Neon has the new plan. An older change is ignored. */
  setPlan(plan: PlanId, changedAt: string): void {
    const current = this.ctx.storage.kv.get<PlanCopy>("plan");
    if (current && new Date(current.changedAt) > new Date(changedAt)) return;
    this.ctx.storage.kv.put("plan", { plan, changedAt });
  }

  private plan(): PlanId {
    const stored = this.ctx.storage.kv.get<PlanCopy>("plan")?.plan;
    return PLAN_IDS.find((id) => id === stored) ?? "free";
  }
}

/**
 * For background work, checked right before it writes: is the company's use
 * still within its plan now? A cancelled subscription drops the company to Free,
 * so work queued under the old plan stops instead of running on unpaid.
 */
export function planAllows(env: Env, orgId: string, meter: Meter): Promise<boolean> {
  return env.COMPANY_USAGE.getByName(tenantObjectName.forCompany({ orgId })).within(meter);
}
