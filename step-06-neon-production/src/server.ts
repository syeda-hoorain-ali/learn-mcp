import { McpServer, type AuthInfo } from "@modelcontextprotocol/server";
import { SERVER_ICONS, SERVER_TITLE } from "./brand";
import { env } from "cloudflare:workers";
import { forTenant, type Query } from "./db";
import type { Tenant } from "./tenant";
import { registerListCompanyMembers } from "./tools/list-company-members";
import { registerOrderTools } from "./tools/orders";
import { registerSalesTools } from "./tools/sales";

/** The tenant that index.ts verified for this request. */
export function tenantFrom(authInfo: AuthInfo | undefined): Tenant {
  const tenant = authInfo?.extra?.tenant as Tenant | undefined;
  // Fail closed: a request that skipped the check gets no server at all.
  if (!tenant) throw new Error("No verified tenant for this request");
  return tenant;
}

// The factory: a fresh server for each request, built for one user in one
// company. Nothing is kept between calls.
export function createServer(tenant: Tenant): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-06", version: "0.1.0", title: SERVER_TITLE, icons: SERVER_ICONS });

  // Sales data lives in Neon, reached through Hyperdrive. A connection opens only
  // when a tool runs, and every query runs in this company's transaction.
  const sales = <Result>(run: (query: Query) => Promise<Result>) =>
    forTenant(env.HYPERDRIVE.connectionString, tenant, run);
  registerSalesTools(server, sales, tenant);
  registerOrderTools(server, sales, tenant);
  // Sign-in data lives in D1.
  registerListCompanyMembers(server, env.AUTH_DB, tenant);

  return server;
}
