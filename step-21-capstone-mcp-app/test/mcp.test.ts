// The tools as a client sees them. The database is replaced by a fake that
// records what it was asked. db/test runs the real SQL.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createServer, tenantFrom } from "../src/server";
import { callConfirmed, callTool, rpc, someToken } from "./client";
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

const WRITES = ["add_terms_document", "add_to_draft", "approve_from_card", "approve_purchase_order", "bulk_import_stock", "cancel_purchase_order", "clear_draft", "create_purchase_order", "invite_member", "manage_subscription", "receive_from_card", "record_delivery", "record_stock_movement", "remove_member", "resume_import", "save_reorder_form", "submit_draft", "update_company_playbook", "update_company_settings", "upgrade_plan"];

describe("the tools", () => {
  it("only the named tools write, and none accepts SQL, a company or a user", async () => {
    const { result } = await rpc("tools/list");

    expect(result.tools.map((tool: any) => tool.name).sort()).toEqual([
      "add_terms_document",
      "add_to_draft",
      "answer_inventory_question",
      "approve_from_card",
      "approve_purchase_order",
      "bulk_import_stock",
      "cancel_purchase_order",
      "clear_draft",
      "create_purchase_order",
      "describe_schema",
      "find_products",
      "get_company_settings",
      "get_import_status",
      "get_inventory_summary",
      "get_my_plan",
      "get_purchase_order",
      "get_reorder_review_guide",
      "get_stock_levels",
      "invite_member",
      "list_company_members",
      "list_my_companies",
      "list_purchase_orders",
      "list_recent_events",
      "list_suppliers",
      "lookup_product",
      "manage_subscription",
      "open_reorder_form",
      "receive_from_card",
      "record_delivery",
      "record_stock_movement",
      "remove_member",
      "resume_import",
      "save_reorder_form",
      "search_supplier_terms",
      "show_inventory_dashboard",
      "submit_draft",
      "update_company_playbook",
      "update_company_settings",
      "upgrade_plan",
      "view_draft",
    ]);
    for (const tool of result.tools) {
      expect(tool.annotations.readOnlyHint, tool.name).toBe(!WRITES.includes(tool.name));
      const inputs = Object.keys(tool.inputSchema.properties ?? {});
      expect(inputs.filter((name) => /sql|org|company|user|price|cost/i.test(name))).toEqual([]);
    }
  });

  it("returns the rows as text and as data", async () => {
    database.rows = [{ product: "Stapler", units: 3, value: 1950 }];
    const result = await callTool("answer_inventory_question", { question: "fastest_moving" });

    expect(result.structuredContent.rows).toEqual(database.rows);
    expect(result.content[0]?.text).toContain("Stapler | 3 | 1950");
  });

  it("asks the database about the signed-in user's company, whatever the model sends", async () => {
    const token = await someToken();
    const org = JSON.parse(atob(token.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/"))).org_id;
    database.rows = [{ product: "Stapler" }];

    // A company or SQL the model adds is refused outright, before the database.
    const extra = await callTool(
      "answer_inventory_question",
      { question: "fastest_moving", org_id: "demo", sql: "SELECT 1" },
      token,
    );
    expect(extra.isError).toBe(true);
    expect(calls).toEqual([]);

    await callTool("answer_inventory_question", { question: "fastest_moving" }, token);

    expect(companies()).toEqual([org]);
    expect(calls.map((c) => c.sql.split(" ")[0])).toEqual(["BEGIN", "SELECT", expect.any(String), "COMMIT"]);
    expect(toolQueries()).toHaveLength(1);
    expect(toolQueries()[0]!.values).toEqual([org]);
    expect(toolQueries()[0]!.sql).not.toContain("SELECT 1");
    expect(database.open).toBe(0);
  });

  it.each([
    ["answer_inventory_question", { question: "DROP TABLE purchase_orders" }],
    ["answer_inventory_question", {}],
    ["record_delivery", { po_ref: "PO-1002", lines: [{ sku: "A4-REAM", quantity: 0 }] }],
    ["record_delivery", { po_ref: "PO-1002", lines: [{ sku: "A4-REAM", quantity: 1, price: 5 }] }],
  ])("rejects bad input to %s before touching the database", async (name, args) => {
    expect((await callTool(name, args)).isError).toBe(true);
    expect(calls).toEqual([]);
  });

  it("says so when the company has no data", async () => {
    const result = await callTool("answer_inventory_question", { question: "slowest_moving" });

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("no stock data");
  });

  it.each([
    ["describe_schema", {}],
    ["answer_inventory_question", { question: "fastest_moving" }],
    ["list_purchase_orders", {}],
    ["get_inventory_summary", { group_by: "supplier" }],
    ["show_inventory_dashboard", {}],
    ["get_stock_levels", {}],
    ["create_purchase_order", { supplier: "A", items: [{ product: "B", quantity: 1 }] }],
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
    ["prompts.json", prompts as EvalPrompt[], 38],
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
    expect(info.name).toBe("learn-mcp-step-21");
    expect(info.title).toBe("Stockroom");
    expect(info.icons.map((i: any) => i.mimeType)).toEqual(["image/svg+xml", "image/png"]);
    for (const icon of info.icons) expect(icon.src).toMatch(/^data:image\//);
  });
});

describe("saving a purchase order", () => {
  const order = { supplier: "A", items: [{ product: "B", quantity: 1 }], idempotency_key: "key-12345678" };

  it("asks the user first when the model calls create_purchase_order", async () => {
    const result = await callTool("create_purchase_order", order);
    expect(result.content[0]?.text).toContain("Nothing has been done yet");
    expect(result.content[0]?.text).toContain("1 x B");
    // Nothing reached the database before the user agreed.
    expect(toolQueries()).toEqual([]);
  });

  it("offers the form's own save to the form only, not to the model", async () => {
    const { result } = await rpc("tools/list");
    const form = result.tools.find((t: any) => t.name === "save_reorder_form");
    expect(form._meta.ui.visibility).toEqual(["app"]);
    const model = result.tools.find((t: any) => t.name === "create_purchase_order");
    expect(model._meta?.ui?.visibility).toBeUndefined();
  });
});

interface EvalPrompt {
  id: number;
  expect: { tool: string | string[]; widget?: string | null | (string | null)[] };
  reading?: unknown;
}
