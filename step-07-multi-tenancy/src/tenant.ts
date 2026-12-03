// The tenant context: who is calling, for which company, with what role and on
// which tier. It is worked out once per request, only from the verified token
// and our own databases, never from a tool argument.
import type { JWTPayload } from "jose";
import { directory, type Placement } from "./tenancy/router";

export type Role = "admin" | "member";

export interface Tenant extends Placement {
  userId: string;
  orgId: string;
  role: Role;
}

// Ids go on to name database rows and keys, so only plain characters pass.
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * Returns null if the token names no company, or if the user is no longer a
 * member of it. Reading the membership on every request means that removing or
 * demoting someone takes effect on their next call, not when the token expires.
 */
export async function resolveTenant(env: Env, claims: JWTPayload): Promise<Tenant | null> {
  const userId = claims.sub;
  const orgId = claims.org_id;
  if (!userId || typeof orgId !== "string") return null;
  if (!SAFE_ID.test(userId) || !SAFE_ID.test(orgId)) return null;

  const member = await env.AUTH_DB.prepare(
    'SELECT role FROM "member" WHERE "userId" = ? AND "organizationId" = ?',
  )
    .bind(userId, orgId)
    .first<{ role: string }>();
  if (!member) return null;

  // Only now, for a real member, ask where the company's data lives.
  const placement = await directory.placementOf(env, orgId);
  return { userId, orgId, role: roleFrom(member.role), ...placement };
}

/** Better Auth stores several roles as a comma-separated list. */
export function roleFrom(stored: string): Role {
  const roles = stored.split(",");
  return roles.includes("admin") || roles.includes("owner") ? "admin" : "member";
}
