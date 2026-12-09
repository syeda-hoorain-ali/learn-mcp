// Every name the server stores or sends starts with the company, so two
// companies can never share a cache entry, an object or a message.
import type { Tenant } from "../tenant";

// No colons, so one part can't pretend to be two.
const PART = /^[A-Za-z0-9_.-]{1,128}$/;

function part(value: string): string {
  if (!PART.test(value)) throw new Error("Not a safe name part");
  return value;
}

/** A Workers KV key, such as org:<orgId>:settings. */
export function tenantKey(ctx: Pick<Tenant, "orgId">, ...parts: [string, ...string[]]): string {
  return ["org", part(ctx.orgId), ...parts.map(part)].join(":");
}

/** The Durable Object that holds one user's state in one company (step 11). */
export function tenantObjectName(ctx: Pick<Tenant, "orgId" | "userId">): string {
  return tenantKey(ctx, "user", ctx.userId);
}

/**
 * Travels with every queue message, Workflow run, task and event (step 12 on).
 * Whoever handles it must check the membership again before touching data.
 */
export interface TenantEnvelope {
  orgId: string;
  userId: string;
  requestId: string;
}

export function tenantEnvelope(
  ctx: Pick<Tenant, "orgId" | "userId">,
  requestId: string = crypto.randomUUID(),
): TenantEnvelope {
  return { orgId: ctx.orgId, userId: ctx.userId, requestId };
}

/**
 * The Durable Object that holds company-wide state, from the company alone
 * (step 20: the plan and this month's use, org:<orgId>:usage). Kept on
 * tenantObjectName, so every getByName still names the tenant helper.
 */
tenantObjectName.forCompany = (ctx: Pick<Tenant, "orgId">): string => tenantKey(ctx, "usage");
