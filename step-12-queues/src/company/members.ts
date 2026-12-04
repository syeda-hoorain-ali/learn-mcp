// Inviting and removing people. The organization plugin's web endpoints expect a
// browser session, not the connector's token, so we write through Better Auth's
// database adapter. Every read and write names the company from the tenant
// context, and the tools check that the caller is an admin first.
import type { Tenant } from "../tenant";

type Where = { field: string; value: string }[];

/** The part of Better Auth's database adapter used here. */
export interface Adapter {
  findOne<T>(input: { model: string; where: Where }): Promise<T | null>;
  create<T>(input: { model: string; data: Record<string, unknown> }): Promise<T>;
  deleteMany(input: { model: string; where: Where }): Promise<number>;
}

const INVITATION_DAYS = 7;

const company = (tenant: Pick<Tenant, "orgId">) => ({ field: "organizationId", value: tenant.orgId });

async function memberByEmail(adapter: Adapter, tenant: Pick<Tenant, "orgId">, email: string) {
  const user = await adapter.findOne<{ id: string }>({
    model: "user",
    where: [{ field: "email", value: email }],
  });
  if (!user) return null;
  const member = await adapter.findOne<{ id: string }>({
    model: "member",
    where: [company(tenant), { field: "userId", value: user.id }],
  });
  return member ? { memberId: member.id, userId: user.id } : null;
}

const invitationsFor = (tenant: Pick<Tenant, "orgId">, email: string) => ({
  model: "invitation",
  where: [company(tenant), { field: "email", value: email }, { field: "status", value: "pending" }],
});

export async function invite(
  adapter: Adapter,
  tenant: Pick<Tenant, "orgId" | "userId">,
  email: string,
  role: "admin" | "member",
) {
  if (await memberByEmail(adapter, tenant, email)) return { outcome: "already_member" as const };
  // One open invitation per person: a new one replaces the old.
  await adapter.deleteMany(invitationsFor(tenant, email));
  const expiresAt = new Date(Date.now() + INVITATION_DAYS * 86_400_000);
  const invitation = await adapter.create<{ id: string }>({
    model: "invitation",
    data: {
      organizationId: tenant.orgId,
      email,
      role,
      status: "pending",
      inviterId: tenant.userId,
      expiresAt,
      createdAt: new Date(),
    },
  });
  return { outcome: "invited" as const, id: invitation.id, expiresAt };
}

export async function remove(
  adapter: Adapter,
  tenant: Pick<Tenant, "orgId" | "userId">,
  email: string,
) {
  const found = await memberByEmail(adapter, tenant, email);
  if (found?.userId === tenant.userId) return "self" as const;
  if (found) {
    // The person the company was made for stays. Their sign-in relies on it,
    // and it means a company always keeps at least one admin.
    const org = await adapter.findOne<{ slug: string }>({
      model: "organization",
      where: [{ field: "id", value: tenant.orgId }],
    });
    if (org?.slug === `personal-${found.userId}`) return "founder" as const;
  }
  const cancelled = await adapter.deleteMany(invitationsFor(tenant, email));
  if (!found) return cancelled ? ("invitation_cancelled" as const) : ("not_found" as const);
  await adapter.deleteMany({
    model: "member",
    where: [company(tenant), { field: "id", value: found.memberId }],
  });
  return "removed" as const;
}
