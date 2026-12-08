// Tenant-scoped names: two companies can never share one.
import { describe, expect, it } from "vitest";
import { tenantEnvelope, tenantKey, tenantObjectName } from "../../src/tenancy/names";

const a = { orgId: "orgA", userId: "sara" };
const b = { orgId: "orgB", userId: "sara" };

describe("tenant-scoped names", () => {
  it("start with the company", () => {
    expect(tenantKey(a, "settings")).toBe("org:orgA:settings");
    expect(tenantObjectName(a)).toBe("org:orgA:user:sara");
    expect(tenantObjectName(a)).not.toBe(tenantObjectName(b));
  });

  it.each(["x:org:orgB:settings", "", "a b", "../x"])("refuse the part %j", (part) => {
    expect(() => tenantKey(a, part)).toThrow("Not a safe name part");
  });

  it("refuse a company id that could reach into another's names", () => {
    expect(() => tenantKey({ orgId: "orgA:user" }, "settings")).toThrow();
  });

  it("put the company, user and request in the envelope", () => {
    expect(tenantEnvelope(a, "req-1")).toEqual({ orgId: "orgA", userId: "sara", requestId: "req-1" });
    expect(tenantEnvelope(a).requestId).not.toBe(tenantEnvelope(a).requestId);
  });
});
