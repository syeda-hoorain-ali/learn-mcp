// The tools as a client sees them. The database is replaced by a fake that
// records what it was asked. db/test runs the real SQL.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createServer, tenantFrom } from "../src/server";
import { callTool, rpc, someToken } from "./client";
import { calls, database, useFakeDatabase } from "./fake-database";

const tenant = { userId: "user-1", orgId: "org-1", isAdmin: false };

beforeEach(() => useFakeDatabase());

describe("server", () => {
  it("builds a new server on every call", () => {
    expect(createServer(tenant)).not.toBe(createServer(tenant));
  });

  it("builds no server without a verified tenant", () => {
    expect(() => tenantFrom(undefined)).toThrow("No verified tenant");
  });
});

describe("the tools", () => {
  it("are all read-only, and none accepts SQL or a company", async () => {
    const { result } = await rpc("tools/list");

    expect(result.tools.map((tool: any) => tool.name).sort()).toEqual([
      "answer_business_question",
      "compare_designs",
      "describe_schema",
      "list_company_members",
    ]);
    for (const tool of result.tools) {
      expect(tool.annotations.readOnlyHint).toBe(true);
      const inputs = Object.keys(tool.inputSchema.properties ?? {});
      expect(inputs.every((name) => name === "question")).toBe(true);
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

    await callTool(
      "answer_business_question",
      { question: "top_products", org_id: "demo", sql: "SELECT 1" },
      token,
    );

    expect(calls).toHaveLength(1);
    expect(calls[0]!.values).toEqual([org]);
    expect(calls[0]!.sql).not.toContain("SELECT 1");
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
  ])("keeps database details out of the answer when %s fails", async (name, args) => {
    database.error = new Error("password authentication failed for user app_reader");
    const result = await callTool(name, args);

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("try again");
    expect(JSON.stringify(result)).not.toContain("app_reader");
  });
});
