// The Better Auth settings. This file imports only packages, so the script that
// generates the database schema can load it with plain Node.
import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import type { BetterAuthOptions } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { jwt, organization } from "better-auth/plugins";

// The only company endpoints a browser may call: the ones the picker page needs.
const COMPANY_PATHS = new Set(["/organization/list", "/organization/set-active"]);

export interface AuthConfig {
  database: NonNullable<BetterAuthOptions["database"]>;
  baseURL: string;
  secret: string;
  /** Downloads client metadata documents. */
  fetchClientMetadata: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  isClientUrlAllowed: (url: string) => boolean;
  /** The ids of the companies a user belongs to, oldest membership first. */
  companiesOf: (userId: string) => Promise<string[]>;
  createPersonalCompany: (userId: string) => Promise<void>;
}

export function authOptions(config: AuthConfig) {
  // The company a connection is for: the one chosen in this session, or the only
  // one there is. Membership is checked each time.
  async function chosenCompany(userId: string, activeId: unknown) {
    const companies = await config.companiesOf(userId);
    if (typeof activeId === "string" && companies.includes(activeId)) return activeId;
    return companies.length === 1 ? companies[0] : undefined;
  }

  return {
    baseURL: config.baseURL,
    secret: config.secret,
    database: config.database,
    // The jwt plugin's own /token route would hand out tokens outside OAuth.
    disabledPaths: ["/token"],

    // No email verification yet, so an email address proves nothing about who
    // someone is. Never grant access because of an email address alone.
    emailAndPassword: { enabled: true, minPasswordLength: 10 },

    // Slows down password guessing. Stored in D1, because memory isn't shared
    // between copies of the Worker.
    rateLimit: { enabled: true, storage: "database" as const },
    advanced: {
      // Cloudflare sets this header itself, so a caller can't fake their address.
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
    },

    // The organization plugin adds web endpoints that show a company's members
    // to any member. That would get around our admin-only tool, so close them.
    // (ctx.request is only set for web requests, not for our own server calls.)
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        const company = ctx.path.startsWith("/organization/");
        if (ctx.request && company && !COMPANY_PATHS.has(ctx.path)) {
          throw new APIError("NOT_FOUND");
        }
      }),
      // set-active answers with the whole company, member list included.
      after: createAuthMiddleware(async (ctx) => {
        if (!ctx.request || ctx.path !== "/organization/set-active") return;
        if (ctx.context.returned instanceof Error) return;
        return ctx.json({ ok: true });
      }),
    },

    databaseHooks: {
      session: {
        create: {
          // Runs at every sign-in. A first-time user gets a personal company.
          before: async (session: { userId: string } & Record<string, unknown>) => {
            let companies = await config.companiesOf(session.userId);
            if (companies.length === 0) {
              await config.createPersonalCompany(session.userId);
              companies = await config.companiesOf(session.userId);
            }
            return { data: { ...session, activeOrganizationId: companies[0] } };
          },
        },
      },
    },

    plugins: [
      // Signs access tokens, so /mcp can check them without a database lookup.
      jwt({ disableSettingJwtHeader: true }),

      // Companies, members and roles.
      organization({
        // Users can't create extra companies; the server makes the personal one.
        allowUserToCreateOrganization: false,
        creatorRole: "admin",
      }),

      // Turns Better Auth into the OAuth server for this MCP server.
      mcp({
        loginPage: "/sign-in",
        consentPage: "/consent",
        // Tokens are only valid for this exact address (the token's audience).
        resource: `${config.baseURL}/mcp`,
        scopes: ["openid", "profile", "email", "offline_access"],

        // The older way for an app to register. Anyone can call it, which is why
        // a user must still sign in and consent before an app gets a token.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        // Desktop tools such as the MCP Inspector return to http://localhost.
        // This treats them as native apps, which may. Web apps still need https.
        clientRegistrationDefaultApplicationType: "infer",

        // After sign-in, ask which company to connect, if there is a choice.
        postLogin: {
          page: "/select-company",
          shouldRedirect: async ({ user, session, isContinuation }) => {
            const companies = await config.companiesOf(user.id);
            if (companies.length <= 1) return false;
            const active = session.activeOrganizationId;
            const picked = typeof active === "string" && companies.includes(active);
            return !(isContinuation && picked);
          },
          // Ties the user's consent, and so the token, to one company.
          consentReferenceId: async ({ user, session }) => {
            const company = await chosenCompany(user.id, session.activeOrganizationId);
            if (!company) {
              throw new APIError("BAD_REQUEST", { message: "Choose a company first." });
            }
            return company;
          },
        },
        // Writes that company into the access token.
        customAccessTokenClaims: ({ referenceId }) =>
          referenceId ? { org_id: referenceId } : {},
      }),

      // The preferred way for an app to identify itself: its client_id is the
      // URL of a document describing it.
      cimd({
        metadataProfile: "mcp-2026-07-28",
        fetchClientMetadataResource: config.fetchClientMetadata,
        isMetadataDocumentUrlAllowed: (url) => config.isClientUrlAllowed(url),
      }),
    ],
  } satisfies BetterAuthOptions;
}
