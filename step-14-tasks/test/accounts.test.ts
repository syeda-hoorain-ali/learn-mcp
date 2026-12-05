// Choosing which account to connect with, in a browser that may hold several.
import { describe, expect, it } from "vitest";
import { Browser, call, connect, RESOURCE, signUp } from "./oauth";

describe("connecting while signed in", () => {
  it("asks which account, then shows the allow screen every time", async () => {
    const user = await signUp("returning");
    expect((await connect(user)).pages).toEqual(["/select-account", "/consent"]);
    // The same person connecting again is asked both again.
    expect((await connect(user)).pages).toEqual(["/select-account", "/consent"]);
  });

  it("keeps two accounts in one browser and connects the chosen one", async () => {
    const first = await signUp("first");
    // Signing up again in the same browser adds a second account.
    const added = await first.browser.fetch("/api/auth/sign-up/email", {
      name: "second",
      email: `second-${crypto.randomUUID().slice(0, 8)}@example.com`,
      password: "a-long-test-password",
    });
    expect(added.ok).toBe(true);

    type Device = { user: { id: string }; session: { token: string } }[];
    const list = async () =>
      (await (await first.browser.fetch("/api/auth/multi-session/list-device-sessions")).json()) as Device;
    const accounts = await list();
    expect(accounts).toHaveLength(2);

    const mine = accounts.find((a) => a.user.id === first.userId)!;
    await first.browser.fetch("/api/auth/multi-session/set-active", { sessionToken: mine.session.token });
    expect((await connect(first)).claims.sub).toBe(first.userId);

    await first.browser.fetch("/api/auth/multi-session/revoke", { sessionToken: mine.session.token });
    expect((await list()).map((a) => a.user.id)).not.toContain(first.userId);
  });

  it("goes on to the allow screen after signing in from the app's request", async () => {
    const user = await signUp("back");
    const register = await user.browser.fetch("/api/auth/oauth2/register", {
      client_name: "Test app",
      redirect_uris: ["http://localhost:3000/callback"],
      token_endpoint_auth_method: "none",
    });
    const { client_id } = (await register.json()) as { client_id: string };
    const authorize = new URLSearchParams({
      response_type: "code",
      client_id,
      redirect_uri: "http://localhost:3000/callback",
      scope: "openid",
      code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
      code_challenge_method: "S256",
      resource: RESOURCE,
    });
    const where = async (response: Response) => {
      const to = response.headers.get("location") ?? ((await response.json()) as { url: string }).url;
      return new URL(to, "http://localhost:8787");
    };
    // A signed-out browser, and one pressing "Use another account".
    const fresh = new Browser();
    for (const browser of [fresh, user.browser]) {
      const first = await where(await browser.fetch(`/api/auth/oauth2/authorize?${authorize}`));
      expect(first.pathname).toBe(browser === fresh ? "/sign-in" : "/select-account");
      const signedIn = await browser.fetch("/api/auth/sign-in/email", {
        email: user.email,
        password: "a-long-test-password",
        oauth_query: first.search.slice(1),
      });
      expect((await where(signedIn)).pathname).toBe("/consent");
    }
  });

  it("serves the page safely", async () => {
    const response = await call("/select-account");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  });
});
