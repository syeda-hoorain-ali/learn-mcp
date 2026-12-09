// The tools as a client sees them. The database is replaced by a fake that
// records what it was asked. db/test runs the real SQL.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createServer, tenantFrom } from "../src/server";
import { callConfirmed, callTool, rpc, someToken } from "./client";
import dashboardPrompts from "../evals/dashboard.json";
import prompts from "../evals/prompts.json";
import { calls, companies, database, toolQueries, useFakeDatabase } from "./fake-database";

const tenant = { userId: "user-1", orgId: "org-1", role: "member" as const, tier: "shared" as const, database: "HYPERDRIVE" };

beforeEach(() => useFakeDatabase());

describe("server", () => {
  it("builds a new server on every call", () => {
    expect(createServer(tenant)).not.toBe(createServer(tenant));
  });

  it("builds no server without a verified tenant", () => {
    expect(() => tenantFrom(undefined)).toThrow("No verified tenant");
  });
});

const WRITES = ["add_policy_document", "add_to_draft", "approve_report", "generate_sales_report", "start_sales_report", "bulk_import_orders", "clear_draft", "create_order", "invite_member", "remove_member", "resume_import", "save_order_form", "submit_draft", "update_company_playbook", "update_company_settings", "upgrade_plan", "manage_subscription"];

describe("the tools", () => {
  it("only the named tools write, and none accepts SQL, a company or a user", async () => {
    const { result } = await rpc("tools/list");

    expect(result.tools.map((tool: any) => tool.name).sort()).toEqual([
      "add_policy_document",
      "add_to_draft",
      "answer_business_question",
      "approve_report",
      "bulk_import_orders",
      "clear_draft",
      "compare_designs",
      "create_order",
      "describe_schema",
      "find_products",
      "generate_sales_report",
      "get_company_settings",
      "get_import_status",
      "get_my_plan",
      "get_report_status",
      "get_sales_forecast",
      "get_sales_review_guide",
      "get_sales_summary",
      "invite_member",
      "list_company_members",
      "list_my_companies",
      "list_orders",
      "list_recent_events",
      "manage_subscription",
      "open_order_form",
      "remove_member",
      "resume_import",
      "save_order_form",
      "search_sales_policy",
      "show_sales_dashboard",
      "start_sales_report",
      "submit_draft",
      "update_company_playbook",
      "update_company_settings",
      "upgrade_plan",
      "view_draft",
    ]);
    for (const tool of result.tools) {
      expect(tool.annotations.readOnlyHint, tool.name).toBe(!WRITES.includes(tool.name));
      const inputs = Object.keys(tool.inputSchema.properties ?? {});
      expect(inputs.filter((name) => /sql|org|company|user|price/i.test(name))).toEqual([]);
    }
  });

  it("returns the rows as text and as data", async () => {
    database.rows = [{ product: "Stapler", units: 3, revenue: 1950 }];
    const result = await callTool("answer_business_question", { question: "top_products" });

    expect(result.structuredContent.rows).toEqual(database.rows);
    expect(result.content[0]?.text).toContain("Stapler | 3 | 1950");
  });

  it("asks the database about the signed-in user's company, whatever the model sends", async () => {
    const token = await someToken();
    const org = JSON.parse(atob(token.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/"))).org_id;
    database.rows = [{ product: "Stapler" }];

    // A company or SQL the model adds is refused outright, before the database.
    const extra = await callTool(
      "answer_business_question",
      { question: "top_products", org_id: "demo", sql: "SELECT 1" },
      token,
    );
    expect(extra.isError).toBe(true);
    expect(calls).toEqual([]);

    await callTool("answer_business_question", { question: "top_products" }, token);

    expect(companies()).toEqual([org]);
    expect(calls.map((c) => c.sql.split(" ")[0])).toEqual(["BEGIN", "SELECT", expect.any(String), "COMMIT"]);
    expect(toolQueries()).toHaveLength(1);
    expect(toolQueries()[0]!.values).toEqual([org]);
    expect(toolQueries()[0]!.sql).not.toContain("SELECT 1");
    expect(database.open).toBe(0);
  });

  it.each([
    ["answer_business_question", { question: "DROP TABLE orders" }],
    ["answer_business_question", {}],
    ["compare_designs", { question: "top_products" }],
  ])("rejects bad input to %s before touching the database", async (name, args) => {
    expect((await callTool(name, args)).isError).toBe(true);
    expect(calls).toEqual([]);
  });

  it("says so when the company has no data", async () => {
    const result = await callTool("answer_business_question", { question: "best_customers" });

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("no sales data");
  });

  it.each([
    ["describe_schema", {}],
    ["answer_business_question", { question: "top_products" }],
    ["compare_designs", { question: "revenue_by_city" }],
    ["list_orders", {}],
    ["get_sales_summary", { group_by: "month" }],
    ["show_sales_dashboard", { period: "last_quarter" }],
    ["get_sales_forecast", {}],
    ["create_order", { customer: "A", items: [{ product: "B", quantity: 1 }] }],
  ])("keeps database details out of the answer when %s fails", async (name, args) => {
    database.error = new Error("password authentication failed for user app_connector");
    const result = await callConfirmed(name, args);

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toMatch(/try(ing)? again/);
    expect(JSON.stringify(result)).not.toContain("app_connector");
  });
});

// The eval set (evals/prompts.json) names tools and widgets. If a tool is renamed or
// its widget changes, the set must change with it, or the evals would test a server
// that no longer exists.
describe("the eval sets", () => {
  it.each([
    ["prompts.json", prompts as EvalPrompt[], 35],
    ["dashboard.json", dashboardPrompts as EvalPrompt[], 20],
  ])("%s names only real tools, and only screens those tools show", async (_file, set, size) => {
    const { result } = await rpc("tools/list");
    const tools = new Map<string, any>(result.tools.map((tool: any) => [tool.name, tool]));
    expect(set).toHaveLength(size);
    expect(new Set(set.map((p) => p.id)).size).toBe(size);
    for (const p of set) {
      const names = [p.expect.tool].flat();
      for (const name of names) expect(tools.has(name), `prompt ${p.id}: no tool ${name}`).toBe(true);
      if (!("widget" in p.expect)) continue;
      // Each screen named (null: none) is the one some expected tool shows.
      const shown = names.map((name) => tools.get(name)._meta?.ui?.resourceUri ?? null);
      for (const widget of [p.expect.widget].flat()) expect(shown, `prompt ${p.id}`).toContain(widget);
    }
  });

  it("keeps the wrong-reading cases, which name what a right and a wrong answer say", () => {
    expect((prompts as EvalPrompt[]).filter((p) => "reading" in p).length).toBeGreaterThanOrEqual(6);
  });
});

describe("the server", () => {
  it("introduces itself with Stockroom's name and logo", async () => {
    const { result } = await rpc("server/discover");
    const info = result._meta["io.modelcontextprotocol/serverInfo"];
    expect(info.name).toBe("learn-mcp-step-20");
    expect(info.title).toBe("Stockroom");
    expect(info.icons.map((i: any) => i.mimeType)).toEqual(["image/svg+xml", "image/png"]);
    for (const icon of info.icons) expect(icon.src).toMatch(/^data:image\//);
  });
});

describe("saving an order", () => {
  const order = { customer: "A", items: [{ product: "B", quantity: 1 }], idempotency_key: "key-12345678" };

  it("asks the user first when the model calls create_order", async () => {
    const result = await callTool("create_order", order);
    expect(result.content[0]?.text).toContain("Nothing has been done yet");
    expect(result.content[0]?.text).toContain("1 x B");
    // Nothing reached the database before the user agreed.
    expect(toolQueries()).toEqual([]);
  });

  it("offers the form's own save to the form only, not to the model", async () => {
    const { result } = await rpc("tools/list");
    const form = result.tools.find((t: any) => t.name === "save_order_form");
    expect(form._meta.ui.visibility).toEqual(["app"]);
    const model = result.tools.find((t: any) => t.name === "create_order");
    expect(model._meta?.ui?.visibility).toBeUndefined();
  });
});

interface EvalPrompt {
  id: number;
  expect: { tool: string | string[]; widget?: string | null | (string | null)[] };
  reading?: unknown;
}
