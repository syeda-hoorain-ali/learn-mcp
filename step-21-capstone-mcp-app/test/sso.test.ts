// Company sign-in, with a pretend identity provider answering the server's calls.
import { env } from "cloudflare:workers";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { callTool } from "./client";
import { Browser, connect, signUp, type User } from "./oauth";

const IDP = "https://idp.acme.test";
const CLIENT_ID = "stockroom";

// What the pretend provider will say about the person signing in.
let person = { sub: "okta-1", email: "sana@acme.test", name: "Sana" };
const realFetch = globalThis.fetch;

beforeAll(async () => {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256", use: "sig" };

  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin !== IDP) return realFetch(input, init);
    if (url.pathname === "/keys") return Response.json({ keys: [jwk] });
    if (url.pathname === "/userinfo") return Response.json(person);
    if (url.pathname === "/token") {
      const idToken = await new SignJWT({ email: person.email, name: person.name })
        .setProtectedHeader({ alg: "RS256", kid: "k1" })
        .setIssuer(IDP)
        .setAudience(CLIENT_ID)
        .setSubject(person.sub)
        .setIssuedAt()
        .setExpirationTime("5m")
        .sign(privateKey);
      return Response.json({ access_token: "idp-token", token_type: "Bearer", id_token: idToken });
    }
    return new Response("not found", { status: 404 });
  });
});
afterAll(() => vi.unstubAllGlobals());

// Links a company to the pretend provider, as scripts/add-sso.mjs does.
async function linkCompany(owner: User): Promise<string> {
  const orgId = (await connect(owner)).claims.org_id as string;
  const config = {
    issuer: IDP,
    clientId: CLIENT_ID,
    clientSecret: "test-client-secret",
    discoveryEndpoint: `${IDP}/.well-known/openid-configuration`,
    authorizationEndpoint: `${IDP}/authorize`,
    tokenEndpoint: `${IDP}/token`,
    jwksEndpoint: `${IDP}/keys`,
    userInfoEndpoint: `${IDP}/userinfo`,
    tokenEndpointAuthentication: "client_secret_basic",
    scopes: ["openid", "email", "profile"],
    pkce: true,
    overrideUserInfo: false,
  };
  await env.AUTH_DB.prepare(
    `INSERT OR REPLACE INTO "ssoProvider"
     ("id", "providerId", "issuer", "domain", "oidcConfig", "userId", "organizationId")
     VALUES ('acme', 'acme', ?, 'acme.test', ?, ?, ?)`,
  )
    .bind(IDP, JSON.stringify(config), owner.userId, orgId)
    .run();
  return orgId;
}

// Goes to the provider and comes back, as a browser would.
async function companySignIn(browser: Browser, email: string, oauthQuery?: string) {
  const started = await browser.fetch("/api/auth/sign-in/sso", {
    email,
    callbackURL: "/sign-in",
    errorCallbackURL: "/sign-in",
    oauth_query: oauthQuery,
  });
  const { url } = (await started.json()) as { url: string };
  const state = new URL(url).searchParams.get("state");
  const back = await browser.navigate(`/api/auth/sso/callback/acme?code=abc&state=${state}`);
  return { providerUrl: new URL(url), back };
}

describe("company sign-in (SSO)", () => {
  let company: string;

  beforeAll(async () => {
    company = await linkCompany(await signUp("acme-owner"));
  });

  it("makes a new employee a member of the company, and lets them connect to it", async () => {
    person = { sub: "okta-sana", email: "sana@acme.test", name: "Sana" };
    const browser = new Browser();
    const { providerUrl, back } = await companySignIn(browser, person.email);

    expect(providerUrl.origin).toBe(IDP);
    expect(back.headers.get("location")).not.toContain("error");
    const user = await env.AUTH_DB.prepare('SELECT "id" FROM "user" WHERE "email" = ?')
      .bind(person.email)
      .first<{ id: string }>();
    expect(user).not.toBeNull();

    // They have their personal company and the employer's, so they choose.
    const connection = await connect({ browser, userId: user!.id, email: person.email }, company);
    expect(connection.pages).toEqual(["/select-account", "/select-company", "/consent"]);
    expect(connection.claims.org_id).toBe(company);

    // The provider proved who they are. Their role is still ours to decide.
    const refused = await callTool("list_company_members", {}, connection.token);
    expect(refused.isError).toBe(true);
  });

  it("resumes the app's connection after the provider sends the person back", async () => {
    person = { sub: "okta-omar", email: "omar@acme.test", name: "Omar" };
    const browser = new Browser();
    const registration = await browser.fetch("/api/auth/oauth2/register", {
      client_name: "Test app",
      redirect_uris: ["http://localhost:3000/callback"],
      token_endpoint_auth_method: "none",
    });
    const { client_id } = (await registration.json()) as { client_id: string };
    const query = new URLSearchParams({
      response_type: "code",
      client_id,
      redirect_uri: "http://localhost:3000/callback",
      scope: "openid",
      state: "s",
      code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
      code_challenge_method: "S256",
      resource: "http://localhost:8787/mcp",
    });
    const authorize = await browser.fetch(`/api/auth/oauth2/authorize?${query}`);
    const text = await authorize.text();
    const signInPage = new URL(
      authorize.headers.get("location") ?? (JSON.parse(text) as { url: string }).url,
      "http://localhost:8787",
    );
    expect(signInPage.pathname).toBe("/sign-in");

    const { back } = await companySignIn(browser, person.email, signInPage.search.slice(1));
    // Straight on to the company picker, not back to an empty sign-in page.
    expect(back.headers.get("location")).toContain("/select-company");
  });

  it("won't take over an existing password account with the same email", async () => {
    const existing = await signUp("victim");
    await env.AUTH_DB.prepare('UPDATE "user" SET "email" = ? WHERE "id" = ?')
      .bind("victim@acme.test", existing.userId)
      .run();
    person = { sub: "okta-intruder", email: "victim@acme.test", name: "Intruder" };

    const browser = new Browser();
    const { back } = await companySignIn(browser, person.email);

    expect(back.headers.get("location")).toContain("error");
    const session = await browser.fetch("/api/auth/get-session");
    expect(await session.text()).not.toContain(existing.userId);
  });

  it.each(["register", "update-provider", "delete-provider", "providers", "get-provider"])(
    "doesn't let a signed-in admin use /sso/%s over the web",
    async (path) => {
      const { browser } = await signUp("curious");
      const body = path.startsWith("providers") || path.startsWith("get") ? undefined : {};
      expect((await browser.fetch(`/api/auth/sso/${path}`, body)).status).toBe(404);
    },
  );
});
