import { betterAuth } from "better-auth";
import { env } from "cloudflare:workers";
import { createClientMetadataFetch, isAllowedClientUrl } from "./client-fetch";
import { authOptions } from "./options";

export const resourceUrl = () => `${env.BASE_URL}/mcp`;

async function companiesOf(userId: string): Promise<string[]> {
  const { results } = await env.AUTH_DB.prepare(
    'SELECT "organizationId" FROM "member" WHERE "userId" = ? ORDER BY "createdAt", "id"',
  )
    .bind(userId)
    .all<{ organizationId: string }>();
  return results.map((row) => row.organizationId);
}

// Read from the providers the server's owner registered.
async function ssoOrigins(): Promise<string[]> {
  const { results } = await env.AUTH_DB.prepare('SELECT "oidcConfig" FROM "ssoProvider"').all<{
    oidcConfig: string | null;
  }>();
  const endpoints = [
    "issuer",
    "discoveryEndpoint",
    "authorizationEndpoint",
    "tokenEndpoint",
    "jwksEndpoint",
    "userInfoEndpoint",
  ];
  const origins = results.flatMap(({ oidcConfig }) => {
    const config = JSON.parse(oidcConfig ?? "{}") as Record<string, unknown>;
    return endpoints.flatMap((key) =>
      typeof config[key] === "string" ? [new URL(config[key]).origin] : [],
    );
  });
  return [...new Set(origins)];
}

// Built for each request. It is only configuration, and creating it per request
// means no unfinished database work is ever shared between two requests.
export function createAuth() {
  const allowedHosts = new Set(env.CIMD_ALLOWED_HOSTS.split(",").map((h) => h.trim()));

  const auth = betterAuth(
    authOptions({
      database: env.AUTH_DB,
      baseURL: env.BASE_URL,
      secret: env.BETTER_AUTH_SECRET,
      fetchClientMetadata: createClientMetadataFetch(allowedHosts),
      isClientUrlAllowed: (url) => isAllowedClientUrl(new URL(url), allowedHosts),
      companiesOf,
      ssoOrigins,
      createPersonalCompany: async (userId): Promise<void> => {
        // Named after the person, so two companies can be told apart.
        const user = await env.AUTH_DB.prepare('SELECT "name" FROM "user" WHERE "id" = ?')
          .bind(userId)
          .first<{ name: string }>();
        const name = user?.name ? `${user.name}'s company` : "Personal company";
        try {
          await auth.api.createOrganization({
            // The slug is unique, so two sign-ins at the same moment can't make
            // two personal companies.
            body: { name, slug: `personal-${userId}`, userId },
          });
        } catch (error) {
          // Fine if the other sign-in created it first. Anything else is real.
          if ((await companiesOf(userId)).length === 0) throw error;
        }
      },
    }),
  );
  return auth;
}
