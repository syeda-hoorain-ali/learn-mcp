import { McpServer, type AuthInfo } from "@modelcontextprotocol/server";
import { SERVER_ICONS, SERVER_TITLE } from "./brand";
import { env } from "cloudflare:workers";
import { createAuth } from "./auth";
import { guardTools } from "./auth/scopes";
import { auditTools } from "./security/audit";
import { markUntrusted } from "./security/untrusted";
import { confirmer, createCodec, type Pending } from "./security/confirm";
import type { RequestStateCodec } from "@modelcontextprotocol/server";
import { announcing } from "./events/publish";
import { registerEvents } from "./events/register";
import { embedderFrom } from "./search/embedder";
import { resolveTenant, type Tenant } from "./tenant";
import { reportService } from "./reports/service";
import { registerSkills } from "./skills";
import { registerTasks } from "./tasks/register";
import { limitWrites } from "./state/limit-writes";
import { meterTools } from "./billing/meter";
import { offersUpgrades, type Client } from "./billing/listing";
import { tenantObjectName } from "./tenancy/names";
import { databaseFor } from "./tenancy/router";
import { registerDraftTools } from "./tools/drafts";
import { registerEventTools } from "./tools/events";
import { registerCompanyTools } from "./tools/company";
import { registerBillingTools } from "./tools/billing";
import { billingDatabase, readPlan, recordCheckout } from "./billing/store";
import { createCheckout, createPortal } from "./billing/stripe";
import { registerDashboardTools } from "./tools/dashboard";
import { registerImportTools } from "./tools/imports";
import { registerListCompanyMembers } from "./tools/list-company-members";
import { registerOrderTools } from "./tools/orders";
import { registerPlaybookTools } from "./tools/playbook";
import { registerReportTools } from "./tools/reports";
import { registerSalesTools, type SalesDatabase } from "./tools/sales";
import { registerSearchTools } from "./tools/search";
import { registerWidgets } from "./widgets/register";

/** The tenant that index.ts verified for this request. */
export function tenantFrom(authInfo: AuthInfo | undefined): Tenant {
  const tenant = authInfo?.extra?.tenant as Tenant | undefined;
  // Fail closed: a request that skipped the check gets no server at all.
  if (!tenant) throw new Error("No verified tenant for this request");
  return tenant;
}

// The factory: a fresh server for each request, built for one user in one
// company. Nothing is kept between calls.
export function createServer(tenant: Tenant, client: Client = { id: "" }): McpServer {
  // The seal for confirmations. Made when first needed, so a missing secret stops
  // only the tools that ask for a confirmation.
  let sealed: RequestStateCodec<Pending> | undefined;
  const codec = () => (sealed ??= createCodec(env.REQUEST_STATE_SECRET));
  // A confirmation works once: its id is spent in this user's own object.
  const confirm = confirmer(codec, (id) => state.spendConfirmation(id));

  const server = new McpServer(
    { name: "learn-mcp-step-20", version: "1.1.0", title: SERVER_TITLE, icons: SERVER_ICONS },
    // Every echoed requestState is checked before any handler sees it.
    { requestState: { verify: (state, ctx) => codec().verify(state, ctx) } },
  );

  // The router picks the company's database. A connection opens only when a tool
  // runs, and every query runs in this company's transaction.
  const database = databaseFor(env, tenant);
  // This user's own Durable Object in this company, named from the verified
  // sign-in only. It holds their draft order and counts their writes.
  const state = env.USER_STATE.getByName(tenantObjectName(tenant));
  // Before registering any tool: each one needs the scope for what it does.
  guardTools(server);
  // Next, so every call is recorded, even one the rate limit refuses.
  auditTools(server, tenant);
  // Then, so every tool below is counted: writes, reads and searches.
  limitWrites(server, { allowWrite: () => state.allowWrite(), allowRead: (kind) => state.allowRead(kind) });
  // Then the company's plan, after the per-minute limit, so a call that limit
  // refuses never uses up the month. Counted per company, in one object for it.
  const usage = env.COMPANY_USAGE.getByName(tenantObjectName.forCompany(tenant));
  meterTools(server, {
    reserve: (amounts) => usage.reserve(amounts),
    release: (amounts, month) => usage.release(amounts, month),
    confirm,
    upgradeHint: () =>
      offersUpgrades(client)
        ? `A company admin can upgrade now with upgrade_plan, which gives a link to Stripe's payment page (plans: ${env.BASE_URL}/plans).`
        : null,
  });
  // Last, so every result tells the model its values are data.
  markUntrusted(server);
  registerSalesTools(server, database, tenant);
  // For changes that raise events: they are queued for publishing around it.
  const saving: SalesDatabase = (run) => announcing(env, tenant, () => database(run));
  registerOrderTools(server, database, tenant, confirm, saving);
  // The dashboard and forecast: the screens a manager asks for in plain words.
  registerDashboardTools(server, database, tenant);
  registerSearchTools(server, database, embedderFrom(env), tenant, confirm);
  registerCompanyTools(
    server,
    {
      authDb: env.AUTH_DB,
      adapter: async () => (await createAuth().$context).adapter,
      settings: { tenant, database, cache: env.SETTINGS },
      baseURL: env.BASE_URL,
    },
    tenant,
    confirm,
  );
  registerPlaybookTools(server, database, tenant, confirm);
  registerDraftTools(server, database, tenant, state, saving, confirm);
  // Many past orders at once, saved in the background by the queue consumer.
  registerImportTools(server, database, tenant, env.ORDER_IMPORTS, confirm);
  // Sales reports, built by a Workflow that waits for an admin. Offered as MCP
  // tasks too, for apps that support them.
  const reports = reportService(database, tenant, env.SALES_REPORT, async (userId) =>
    Boolean(await resolveTenant(env, { sub: userId, org_id: tenant.orgId })),
  );
  registerReportTools(server, reports, tenant, env.SALES_REPORT);
  registerTasks(server, reports, tenant, () => state.allowWrite());
  // New orders and monthly targets: by poll, push or webhook, and as a tool.
  registerEvents(
    server,
    {
      database,
      state,
      queue: env.EVENT_QUEUE,
      allowWrite: () => state.allowWrite(),
      stillMember: async () => Boolean(await resolveTenant(env, { sub: tenant.userId, org_id: tenant.orgId })),
    },
    tenant,
  );
  registerEventTools(server, database, tenant);
  // How to do whole jobs with these tools, for this company.
  registerSkills(server, database, tenant);
  // The screens the order and sales tools point to.
  registerWidgets(server);
  // Sign-in data lives in D1.
  registerListCompanyMembers(server, env.AUTH_DB, tenant);
  // The company's plan: payment on Stripe's page, the plan from its webhook.
  registerBillingTools(server, tenant, {
    billing: billingDatabase(env, tenant),
    readPlan,
    recordCheckout: (query, sessionId, plan) => recordCheckout(query, tenant, sessionId, plan),
    createCheckout: (plan) => createCheckout(plan, env.BASE_URL),
    createPortal: (customer, switchPlan) => createPortal(customer, env.BASE_URL, switchPlan),
    usage: () => usage.usage(),
    offersUpgrades: offersUpgrades(client),
    plansUrl: `${env.BASE_URL}/plans`,
  });

  return server;
}
