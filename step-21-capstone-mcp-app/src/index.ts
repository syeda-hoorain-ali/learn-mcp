import { requireMcpAuth } from "@better-auth/mcp";
import { iconResponse } from "./brand";
import { handleStripeWebhook } from "./billing/webhook";
import { oauthProviderAuthServerMetadata } from "@better-auth/oauth-provider";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { createAuth, resourceUrl } from "./auth";
import { consumeEvents } from "./events/publish";
import { consumeImports } from "./imports/consumer";
import { renderPage } from "./pages";
import { createServer, tenantFrom } from "./server";
import { resolveTenant } from "./tenant";

// The Workflow class must be exported here too.
export { ApprovePurchaseOrder } from "./approvals/workflow";

// Durable Object classes must be exported from the Worker's entry point.
export { UserState } from "./state/user-state";
export { CompanyUsage } from "./state/company-usage";

// Created once, when the Worker starts. It holds only the factory. The caller's
// identity arrives with each request, in authInfo.
const mcpHandler = createMcpHandler(({ authInfo }) =>
  // The app is named by its OAuth client: step 20 offers no upgrades in ChatGPT.
  createServer(tenantFrom(authInfo), { id: authInfo?.clientId ?? "" }),
);

function handleMcp(request: Request, env: Env): Promise<Response> {
  // requireMcpAuth checks the token's signature, issuer, audience and expiry.
  // Without a valid one it answers 401 and says where to sign in.
  const guarded = requireMcpAuth(
    createAuth(),
    async (verified, claims) => {
      let tenant;
      try {
        tenant = await resolveTenant(env, claims);
      } catch (error) {
        // Without knowing the company's database, nothing may run.
        console.error("Could not resolve the tenant:", (error as Error).name);
        return new Response("Temporarily unavailable. Try again shortly.", { status: 503 });
      }
      if (!tenant) {
        return Response.json(
          {
            jsonrpc: "2.0",
            id: null,
            error: {
              code: -32001,
              message:
                "You are not a member of the company this connection is for. Disconnect and connect again.",
            },
          },
          { status: 403 },
        );
      }
      const authInfo: AuthInfo = {
        token: verified.headers.get("authorization")?.split(" ")[1] ?? "",
        clientId: String(claims.azp),
        // What this token may do: inventory:read, inventory:write, or both.
        scopes: Array.isArray(claims.mcp_scopes) ? claims.mcp_scopes.filter((s): s is string => typeof s === "string") : [],
        expiresAt: claims.exp,
        extra: { tenant },
      };
      return mcpHandler.fetch(verified, { authInfo });
    },
    { resource: resourceUrl() },
  );
  return guarded(request);
}

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    const icon = iconResponse(pathname);
    if (icon) return icon;

    if (pathname === "/mcp") {
      // A browser's CORS preflight carries no token. The handler only answers it.
      if (request.method === "OPTIONS") return mcpHandler(request, env, ctx);
      return handleMcp(request, env);
    }

    // Stripe tells the server about payments here. It carries no user token:
    // its signature is checked instead.
    if (pathname === "/stripe/webhook") return handleStripeWebhook(request, env);

    // Discovery: how a client finds out where and how to sign in.
    if (pathname === "/.well-known/oauth-authorization-server/api/auth") {
      return oauthProviderAuthServerMetadata(createAuth())(request);
    }
    // Sign-in, OAuth and company endpoints, plus the resource metadata.
    if (
      pathname.startsWith("/api/auth/") ||
      pathname.startsWith("/.well-known/oauth-protected-resource")
    ) {
      return createAuth().handler(request);
    }

    if (request.method === "GET") {
      const page = renderPage(pathname);
      if (page) return page;
    }
    return new Response("Not Found", { status: 404 });
  },

  // Events on their way to subscribers, and bulk imports with their dead letters.
  async queue(batch, env) {
    if (batch.queue.endsWith("-event-delivery")) await consumeEvents(batch, env);
    else await consumeImports(batch, env);
  },
} satisfies ExportedHandler<Env>;
