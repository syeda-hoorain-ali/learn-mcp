// Links a company to its OpenID Connect identity provider (Okta, Entra ID and
// others). It writes straight to D1, so only someone with access to the
// Cloudflare account can run it. Running it again for the same id replaces it.
//
//   $env:SSO_CLIENT_SECRET = "..."        (PowerShell; never put it in a file)
//   npm run sso:add -- <admin-email> <provider-id> <email-domain> <issuer-url> <client-id> [--local] [--production]
//
// <admin-email> picks the company: that user's personal company.
import { spawnSync } from "node:child_process";
// Staging unless --production: sets the Wrangler environment for --remote.
import "./lib/stage.mjs";

const args = process.argv.slice(2);
const target = args.includes("--local") ? "--local" : "--remote";
const [adminEmail, providerId, domain, issuerArg, clientId] = args.filter((a) => !a.startsWith("--"));
const clientSecret = process.env.SSO_CLIENT_SECRET;

function stop(message) {
  console.error(message);
  process.exit(1);
}

if (
  !/^[a-z0-9._+-]+@[a-z0-9.-]+$/i.test(adminEmail ?? "") ||
  !/^[a-z0-9-]{2,40}$/.test(providerId ?? "") ||
  !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(domain ?? "") ||
  !issuerArg?.startsWith("https://") ||
  !clientId ||
  !clientSecret
) {
  stop(
    "Usage: set SSO_CLIENT_SECRET, then\n  npm run sso:add -- <admin-email> <provider-id> <email-domain> <https-issuer-url> <client-id> [--local]",
  );
}

// The provider publishes its addresses at a well-known URL.
const issuer = issuerArg.replace(/\/$/, "");
const discoveryEndpoint = `${issuer}/.well-known/openid-configuration`;
const response = await fetch(discoveryEndpoint, { signal: AbortSignal.timeout(15000) });
if (!response.ok) stop(`Discovery failed (${response.status}) at ${discoveryEndpoint}`);
const found = await response.json();
if (found.issuer?.replace(/\/$/, "") !== issuer) {
  stop(`The provider calls itself "${found.issuer}". Use exactly that as the issuer.`);
}
for (const key of ["authorization_endpoint", "token_endpoint", "jwks_uri"]) {
  if (!found[key]?.startsWith("https://")) stop(`The provider has no https ${key}`);
}

const methods = found.token_endpoint_auth_methods_supported ?? ["client_secret_basic"];
const config = {
  issuer: found.issuer,
  clientId,
  clientSecret,
  discoveryEndpoint,
  authorizationEndpoint: found.authorization_endpoint,
  tokenEndpoint: found.token_endpoint,
  jwksEndpoint: found.jwks_uri,
  userInfoEndpoint: found.userinfo_endpoint,
  tokenEndpointAuthentication: methods.includes("client_secret_basic")
    ? "client_secret_basic"
    : "client_secret_post",
  scopes: ["openid", "email", "profile"],
  pkce: true,
  overrideUserInfo: false,
};

// In SQL a quote inside a string is written twice.
const text = (value) => `'${String(value).replaceAll("'", "''")}'`;
const sql = `
INSERT OR REPLACE INTO "ssoProvider"
  ("id", "providerId", "issuer", "domain", "oidcConfig", "userId", "organizationId")
SELECT ${text(providerId)}, ${text(providerId)}, ${text(found.issuer)}, ${text(domain.toLowerCase())},
  ${text(JSON.stringify(config))}, u."id", o."id"
FROM "user" u JOIN "organization" o ON o."slug" = 'personal-' || u."id"
WHERE u."email" = ${text(adminEmail.toLowerCase())}
RETURNING "providerId", "domain", "organizationId"`;

const result = spawnSync(
  process.execPath,
  ["node_modules/wrangler/bin/wrangler.js", "d1", "execute", "AUTH_DB", target, "--command", sql],
  // Wrangler prints only the returned columns, never the secret.
  { stdio: "inherit" },
);
console.log(
  `An empty result means no user has that admin email.\nRedirect URI to enter at your identity provider:\n  <your server address>/api/auth/sso/callback/${providerId}`,
);
process.exit(result.status ?? 1);
