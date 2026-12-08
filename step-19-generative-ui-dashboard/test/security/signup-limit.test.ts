// Risk 15 in SECURITY.md: anyone can create accounts, so one address may only
// create a few an hour.
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { BASE } from "../oauth";

void exports;

async function signUpFrom(ip: string, n: number) {
  return exports.default.fetch(`${BASE}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE, "cf-connecting-ip": ip },
    body: JSON.stringify({ name: "x", email: `limit-${n}-${crypto.randomUUID().slice(0, 8)}@example.com`, password: "a-long-test-password" }),
  });
}

describe("sign-up rate limit", () => {
  it("refuses the eleventh account an hour from one address, and not another address", async () => {
    const ip = "198.51.100.77";
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) statuses.push((await signUpFrom(ip, i)).status);
    expect(statuses.slice(0, 10).every((s) => s === 200)).toBe(true);
    expect(statuses[10]).toBe(429);
    expect((await signUpFrom("198.51.100.78", 0)).status).toBe(200);
  }, 60_000);
});
