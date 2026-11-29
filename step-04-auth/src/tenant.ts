// Who is calling, and for which company. This is worked out once per request,
// only from the verified token and the database, never from a tool argument.
import type { JWTPayload } from "jose";

export interface Tenant {
  userId: string;
  orgId: string;
  isAdmin: boolean;
}

/** Where one user's notes live in KV. */
export interface NoteScope {
  kv: KVNamespace;
  prefix: string;
}

// The ids become parts of a KV key, so an id containing ":" could point at
// somebody else's keys.
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * Returns null if the token names no company, or if the user is no longer a
 * member of it. Reading the membership on every request means that removing or
 * demoting someone takes effect on their next call, not when the token expires.
 */
export async function resolveTenant(
  db: D1Database,
  claims: JWTPayload,
): Promise<Tenant | null> {
  const userId = claims.sub;
  const orgId = claims.org_id;
  if (!userId || typeof orgId !== "string") return null;
  if (!SAFE_ID.test(userId) || !SAFE_ID.test(orgId)) return null;

  const member = await db
    .prepare('SELECT role FROM "member" WHERE "userId" = ? AND "organizationId" = ?')
    .bind(userId, orgId)
    .first<{ role: string }>();
  if (!member) return null;

  // Better Auth stores several roles as a comma-separated list.
  const roles = member.role.split(",");
  return { userId, orgId, isAdmin: roles.includes("admin") || roles.includes("owner") };
}

export function noteScope(kv: KVNamespace, { orgId, userId }: Tenant): NoteScope {
  // The company comes first, so everything it owns shares one prefix.
  return { kv, prefix: `org:${orgId}:user:${userId}:note:` };
}
