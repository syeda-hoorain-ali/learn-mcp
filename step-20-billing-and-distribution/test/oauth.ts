// Signs a test user in the way Claude or ChatGPT does: register the app, send
// the user to authorize, consent, then swap the code for a token.
import { env, exports } from "cloudflare:workers";

export const BASE = "http://localhost:8787";
export const RESOURCE = `${BASE}/mcp`;
const REDIRECT_URI = "http://localhost:3000/callback";

let counter = 0;

export function call(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("host", "localhost:8787");
  return exports.default.fetch(new URL(path, BASE), { ...init, headers, redirect: "manual" });
}

/** A person with a browser: their own cookie and network address. */
export class Browser {
  private cookies = new Map<string, string>();
  // A different address per person, so one test user can't rate-limit another.
  readonly ip = `203.0.${Math.floor(Math.random() * 250)}.${++counter % 250}`;

  // Following a link, as when an identity provider sends the person back.
  navigate(path: string): Promise<Response> {
    return this.fetch(path, undefined, { accept: "text/html", "sec-fetch-mode": "navigate" });
  }

  async fetch(path: string, body?: unknown, extra: Record<string, string> = {}): Promise<Response> {
    const headers: Record<string, string> = {
      accept: "application/json",
      origin: BASE,
      "cf-connecting-ip": this.ip,
      cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "),
      ...extra,
    };
    if (body) headers["content-type"] = "application/json";
    const response = await call(path, {
      method: body ? "POST" : "GET",
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(";");
      const at = pair!.indexOf("=");
      this.cookies.set(pair!.slice(0, at), pair!.slice(at + 1));
    }
    return response;
  }
}

export interface User {
  browser: Browser;
  userId: string;
  email: string;
}

export async function signUp(name: string): Promise<User> {
  const browser = new Browser();
  const email = `${name}-${crypto.randomUUID().slice(0, 8)}@example.com`;
  const response = await browser.fetch("/api/auth/sign-up/email", {
    name,
    email,
    password: "a-long-test-password",
  });
  if (!response.ok) throw new Error(`sign-up ${response.status}: ${await response.text()}`);
  const { user } = (await response.json()) as { user: { id: string } };
  return { browser, userId: user.id, email };
}

async function nextUrl(response: Response): Promise<URL> {
  const location = response.headers.get("location");
  if (location) return new URL(location, BASE);
  const text = await response.text();
  const data = JSON.parse(text || "{}") as { url?: string; redirect_uri?: string };
  const target = data.url ?? data.redirect_uri;
  if (!target) throw new Error(`no redirect (${response.status}): ${text}`);
  return new URL(target, BASE);
}

const base64url = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

export interface Connection {
  token: string;
  claims: Record<string, unknown>;
  /** The pages the user was sent through. */
  pages: string[];
}

/** Connects an app for this user, choosing `companyId` if there is a picker. */
export async function connect(
  user: User,
  companyId?: string,
  /** What the app asks for. Naming no sales scope is how Claude and ChatGPT connect. */
  scope = "openid offline_access",
): Promise<Connection> {
  const { browser } = user;
  const pages: string[] = [];

  const registration = await browser.fetch("/api/auth/oauth2/register", {
    client_name: "Test app",
    redirect_uris: [REDIRECT_URI],
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
  });
  if (!registration.ok) {
    throw new Error(`register ${registration.status}: ${await registration.text()}`);
  }
  const { client_id } = (await registration.json()) as { client_id: string };

  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64url(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
  );
  const authorize = new URLSearchParams({
    response_type: "code",
    client_id,
    redirect_uri: REDIRECT_URI,
    scope,
    state: "test-state",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: RESOURCE,
  });

  let url = await nextUrl(await browser.fetch(`/api/auth/oauth2/authorize?${authorize}`));
  pages.push(url.pathname);

  if (url.pathname === "/select-account") {
    url = await nextUrl(
      await browser.fetch("/api/auth/oauth2/continue", {
        selected: true,
        oauth_query: url.search.slice(1),
      }),
    );
    pages.push(url.pathname);
  }
  if (url.pathname === "/select-company") {
    const query = url.search.slice(1);
    await browser.fetch("/api/auth/organization/set-active", { organizationId: companyId });
    url = await nextUrl(
      await browser.fetch("/api/auth/oauth2/continue", {
        postLogin: true,
        oauth_query: query,
      }),
    );
    pages.push(url.pathname);
  }
  if (url.pathname === "/consent") {
    url = await nextUrl(
      await browser.fetch("/api/auth/oauth2/consent", {
        accept: true,
        oauth_query: url.search.slice(1),
      }),
    );
  }

  const code = url.searchParams.get("code");
  if (!code) throw new Error(`no code, ended at ${url}`);
  const response = await call("/api/auth/oauth2/token", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json",
      // Counted per person too, so many sign-ins in one file don't share a limit.
      "cf-connecting-ip": browser.ip,
    },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT_URI,
      client_id,
      code_verifier: verifier,
      resource: RESOURCE,
    }).toString(),
  });
  if (!response.ok) throw new Error(`token ${response.status}: ${await response.text()}`);
  const { access_token } = (await response.json()) as { access_token: string };
  const payload = access_token.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/");
  return { token: access_token, claims: JSON.parse(atob(payload)), pages };
}

/** Adds a user to a company, as the add-member script does. */
export async function addMember(userId: string, orgId: string, role = "member") {
  await env.AUTH_DB.prepare(
    'INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, ?, ?)',
  )
    .bind(crypto.randomUUID(), orgId, userId, role, new Date().toISOString())
    .run();
}
