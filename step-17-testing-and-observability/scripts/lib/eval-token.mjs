// Gets an access token for an ordinary user of the deployed server, the way an
// app like Claude does: sign in, register an app, authorize, consent, swap the
// code for a token. It is test/oauth.ts for a real server. The user is the one in
// EVAL_EMAIL and EVAL_PASSWORD (.dev.vars), who must already have signed up.
//
// The token is returned and never printed or saved.
import { createHash, randomBytes } from "node:crypto";

const REDIRECT = "http://localhost:3000/callback";
const b64url = (buffer) => Buffer.from(buffer).toString("base64url");

export async function mintToken(resource) {
  const email = process.env.EVAL_EMAIL;
  const password = process.env.EVAL_PASSWORD;
  if (!email || !password) {
    throw new Error("Set EVAL_MCP_TOKEN, or EVAL_EMAIL and EVAL_PASSWORD, in .dev.vars.");
  }
  const origin = new URL(resource).origin;
  const cookies = new Map();

  async function go(path, body, headers = {}) {
    const response = await fetch(new URL(path, origin), {
      method: body ? "POST" : "GET",
      redirect: "manual",
      headers: {
        accept: "application/json",
        origin,
        cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join("; "),
        ...(body ? { "content-type": "application/json" } : {}),
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(";");
      const at = pair.indexOf("=");
      cookies.set(pair.slice(0, at), pair.slice(at + 1));
    }
    return response;
  }
  async function next(response) {
    const location = response.headers.get("location");
    if (location) return new URL(location, origin);
    const text = await response.text();
    const data = JSON.parse(text || "{}");
    const target = data.url ?? data.redirect_uri;
    if (!target) throw new Error(`no redirect (${response.status})`);
    return new URL(target, origin);
  }

  const signIn = await go("/api/auth/sign-in/email", { email, password });
  if (!signIn.ok) throw new Error(`sign-in failed (${signIn.status}). Has this user signed up on the server?`);

  const registration = await go("/api/auth/oauth2/register", {
    client_name: "Stockroom evals",
    redirect_uris: [REDIRECT],
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
  });
  if (!registration.ok) throw new Error(`app registration failed (${registration.status})`);
  const { client_id } = await registration.json();

  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const query = new URLSearchParams({
    response_type: "code",
    client_id,
    redirect_uri: REDIRECT,
    scope: "openid offline_access",
    state: "evals",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource,
  });

  let url = await next(await go(`/api/auth/oauth2/authorize?${query}`));
  if (url.pathname === "/select-account") {
    url = await next(await go("/api/auth/oauth2/continue", { selected: true, oauth_query: url.search.slice(1) }));
  }
  if (url.pathname === "/select-company") {
    const list = await (await go("/api/auth/organization/list")).json();
    const company = process.env.EVAL_COMPANY_ID ?? list[0]?.id;
    if (!company) throw new Error("This user belongs to no company.");
    const oauth_query = url.search.slice(1);
    await go("/api/auth/organization/set-active", { organizationId: company });
    url = await next(await go("/api/auth/oauth2/continue", { postLogin: true, oauth_query }));
  }
  if (url.pathname === "/consent") {
    url = await next(await go("/api/auth/oauth2/consent", { accept: true, oauth_query: url.search.slice(1) }));
  }
  const code = url.searchParams.get("code");
  if (!code) throw new Error(`no authorization code (ended at ${url.pathname})`);

  const response = await fetch(new URL("/api/auth/oauth2/token", origin), {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT,
      client_id,
      code_verifier: verifier,
      resource,
    }).toString(),
  });
  if (!response.ok) throw new Error(`token request failed (${response.status})`);
  return (await response.json()).access_token;
}
