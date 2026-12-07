// The Better Auth settings. This file imports only packages, so the script that
// generates the database schema can load it with plain Node.
import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { sso } from "@better-auth/sso";
import type { BetterAuthOptions } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { jwt, multiSession, organization } from "better-auth/plugins";
import { salesScopesFor, SALES_SCOPES } from "./scope-names";

// The only company endpoints a browser may call: the ones the picker and
// invitation pages need.
const COMPANY_PATHS = new Set([
  "/organization/list",
  "/organization/set-active",
  "/organization/accept-invitation",
]);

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
  /** The web origins of the identity providers that companies sign in with. */
  ssoOrigins: () => Promise<string[]>;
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
    rateLimit: {
      enabled: true,
      storage: "database" as const,
      // Creating accounts is limited harder than signing in: ten an hour from one
      // address (the default is three every ten seconds, which never adds up).
      customRules: { "/sign-up/email": { window: 3600, max: 10 } },
    },
    advanced: {
      // Cloudflare sets this header itself, so a caller can't fake their address.
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
    },

    // The organization plugin adds web endpoints that show a company's members
    // to any member. That would get around our admin-only tool, so close them.
    // (ctx.request is only set for web requests, not for our own server calls.)
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        // Every new connection ends on the allow screen, even if this person
        // allowed the same app before: they may be using another account now.
        // Only the app's own request: the library calls authorize again after
        // the person presses Allow.
        if (ctx.request && new URL(ctx.request.url).pathname.endsWith("/oauth2/authorize")) {
          const prompts = new Set(String(ctx.query?.prompt ?? "").split(" ").filter(Boolean));
          // "none" asks for no screens at all, and can't be combined.
          if (!prompts.has("none")) {
            const prompt = [...prompts.add("consent")].join(" ");
            return { context: { query: { ...ctx.query, prompt } } };
          }
        }
        const company = ctx.path.startsWith("/organization/");
        if (ctx.request && company && !COMPANY_PATHS.has(ctx.path)) {
          throw new APIError("NOT_FOUND");
        }
        // Whoever registers an identity provider decides who can sign in, and
        // every user is the admin of a company. So nobody registers one over the
        // web: the server's owner does it with scripts/add-sso.mjs. Only the
        // provider's return address stays open. SAML is switched off with it.
        const sso = ctx.path.startsWith("/sso/");
        if (ctx.request && sso && !ctx.path.startsWith("/sso/callback")) {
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

    // The server only calls an identity provider whose origin is listed here.
    trustedOrigins: () => config.ssoOrigins(),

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
      // Lets one browser stay signed in to several accounts, to pick between.
      multiSession(),

      // Signs access tokens, so /mcp can check them without a database lookup.
      jwt({ disableSettingJwtHeader: true }),

      // Companies, members and roles.
      organization({
        // Users can't create extra companies; the server makes the personal one.
        allowUserToCreateOrganization: false,
        creatorRole: "admin",
        // Knowing an invitation's id isn't enough: the signed-in user's email
        // must match it and be verified.
        requireEmailVerificationOnInvitation: true,
      }),

      // Single sign-on with a company's own identity provider (OIDC). It proves
      // who someone is. What they may do still comes from our member table.
      sso({
        // Someone signing in through a company's provider joins that company.
        organizationProvisioning: { defaultRole: "member" },
      }),

      // Turns Better Auth into the OAuth server for this MCP server.
      mcp({
        loginPage: "/sign-in",
        consentPage: "/consent",
        // Someone already signed in chooses which account to connect with.
        selectAccount: { page: "/select-account", shouldRedirect: async () => true },
        // Tokens are only valid for this exact address (the token's audience).
        resource: `${config.baseURL}/mcp`,
        scopes: ["openid", "profile", "email", "offline_access", ...SALES_SCOPES],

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
        customAccessTokenClaims: ({ referenceId, scopes }) => ({
          ...(referenceId ? { org_id: referenceId } : {}),
          // Our own claim, so what a token may do is plain to read in it.
          mcp_scopes: salesScopesFor(scopes),
        }),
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
