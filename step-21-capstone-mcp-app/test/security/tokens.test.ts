// Risks 3 and 4 in SECURITY.md: a token must be ours, for this server, still
// valid and naming a company, and what it may do depends on its scopes.
import { exports } from "cloudflare:workers";
import { SignJWT, exportJWK, generateKeyPair } from "jose";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createAuth, resourceUrl } from "../../src/auth";
import { callTool, rpc, send } from "../client";
import { useFakeDatabase } from "../fake-database";
import { BASE, connect, signUp, type Connection, type User } from "../oauth";

void exports;
beforeEach(() => useFakeDatabase());

const ISSUER = `${BASE}/api/auth`;

/** A token signed by us, with any claims. Only possible inside the Worker. */
async function ours(user: User, claims: Record<string, unknown>) {
  const auth = createAuth();
  const { token } = await auth.api.signJWT({
    body: { payload: { sub: user.userId, iss: ISSUER, aud: resourceUrl(), azp: "test", ...claims } },
  });
  return token;
}

describe("a token the server must refuse", () => {
  let user: User;
  let real: Connection;
  beforeAll(async () => {
    user = await signUp("tokens");
    real = await connect(user);
  });

  const statusOf = async (token: string | null) => (await send("tools/list", {}, token)).status;

  it("works when it is a real one", async () => {
    expect(await statusOf(real.token)).toBe(200);
  });

  // The control for the tests below: they build tokens with our own signing key, so
  // one with every claim right must work, or they would prove nothing.
  it("works when we sign it ourselves with every claim right", async () => {
    expect(await statusOf(await ours(user, { org_id: real.claims.org_id, mcp_scopes: ["inventory:read"], azp: "test" }))).toBe(200);
  });

  it("is refused with 401 and a pointer to sign in when there is none", async () => {
    const response = await send("tools/list", {}, null);
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain("resource_metadata");
  });

  it("is refused when it is not a token at all", async () => {
    expect(await statusOf("not-a-token")).toBe(401);
  });

  it("is refused when someone altered the claims of a real one", async () => {
    const [head, , signature] = real.token.split(".");
    const claims = { ...real.claims, org_id: "another-company" };
    const body = btoa(JSON.stringify(claims)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
    expect(await statusOf(`${head}.${body}.${signature}`)).toBe(401);
  });

  it("is refused when it is signed by someone else's key, even with every claim right", async () => {
    const { privateKey } = await generateKeyPair("RS256");
    const forged = await new SignJWT({ org_id: real.claims.org_id, mcp_scopes: ["inventory:read", "inventory:write"] })
      .setProtectedHeader({ alg: "RS256", kid: "attacker" })
      .setSubject(user.userId)
      .setIssuer(ISSUER)
      .setAudience(resourceUrl())
      .setExpirationTime("1h")
      .sign(privateKey);
    expect(await statusOf(forged)).toBe(401);
  });

  it("is refused when it carries no signature (alg none)", async () => {
    const body = (value: object) => btoa(JSON.stringify(value)).replace(/=+$/, "");
    const unsigned = `${body({ alg: "none", typ: "JWT" })}.${body({ ...real.claims, exp: 4102444800 })}.`;
    expect(await statusOf(unsigned)).toBe(401);
  });

  it("is refused when it was issued for another server", async () => {
    expect(await statusOf(await ours(user, { aud: "https://billing.example.com/mcp", org_id: real.claims.org_id }))).toBe(401);
  });

  it("is refused when another issuer signed it", async () => {
    expect(await statusOf(await ours(user, { iss: "https://evil.example.com", org_id: real.claims.org_id }))).toBe(401);
  });

  it("is refused when it has expired", async () => {
    const past = Math.floor(Date.now() / 1000) - 3600;
    expect(await statusOf(await ours(user, { exp: past, iat: past - 60, org_id: real.claims.org_id }))).toBe(401);
  });

  it("is refused with 403 when it names no company, or one the user isn't in", async () => {
    expect(await statusOf(await ours(user, { mcp_scopes: ["inventory:read"], azp: "test" }))).toBe(403);
    expect(await statusOf(await ours(user, { org_id: "some-other-company", mcp_scopes: ["inventory:read"], azp: "test" }))).toBe(403);
  });
});

describe("what a token may do", () => {
  it("carries both scopes when the app names none, as Claude and ChatGPT connect", async () => {
    const { claims } = await connect(await signUp("both"));
    expect(claims.mcp_scopes).toEqual(["inventory:read", "inventory:write"]);
  });

  it("carries only what the app asked for, when it names a sales scope", async () => {
    const { claims } = await connect(await signUp("readonly"), undefined, "openid inventory:read");
    expect(claims.mcp_scopes).toEqual(["inventory:read"]);
  });

  it("lets a read-only token read, and refuses it every tool that changes something", async () => {
    const { token } = await connect(await signUp("reader"), undefined, "openid inventory:read");

    const read = await callTool("list_my_companies", {}, token);
    expect(read.isError).toBeFalsy();

    const { tools } = (await rpc("tools/list", {}, token)).result;
    for (const tool of tools.filter((t: any) => t.annotations?.readOnlyHint !== true)) {
      const response = await send("tools/call", { name: tool.name, arguments: {} }, token);
      expect(response.status, `${tool.name} must be refused`).toBe(403);
      expect(response.headers.get("www-authenticate")).toContain("inventory:write");
    }
  });

  it("refuses a write-only token the tools that read", async () => {
    const { token } = await connect(await signUp("writer"), undefined, "openid inventory:write");
    const response = await send("tools/call", { name: "list_my_companies", arguments: {} }, token);
    expect(response.status).toBe(403);
  });

  it("applies the same scopes to the Events methods", async () => {
    const { token: reader } = await connect(await signUp("event-reader"), undefined, "openid inventory:read");
    const list = await rpc("events/list", {}, reader);
    expect(list.error).toBeUndefined();

    const subscribe = await rpc(
      "events/subscribe",
      {
        name: "order.created",
        delivery: { mode: "webhook", url: "https://example.com/hook", secret: "whsec_" + btoa("a".repeat(32)) },
      },
      reader,
    );
    expect(subscribe.error?.code).toBe(-32024);
  });
});
