import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createServer } from "../src/server";

const PROTOCOL_VERSION = "2026-07-28";

interface ToolResult {
  isError?: boolean;
  content: { text: string }[];
  structuredContent?: any; // any: each tool returns a different shape.
}

// A raw 2026-07-28 request, as a client sends it.
async function call(tool: string, args: Record<string, unknown>): Promise<ToolResult> {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      // An in-process fetch sends no Host header, which the handler requires.
      host: "localhost",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": PROTOCOL_VERSION,
      "mcp-method": "tools/call",
      "mcp-name": tool,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: tool,
        arguments: args,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
          "io.modelcontextprotocol/clientInfo": { name: "test", version: "1.0.0" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
  expect(response.status).toBe(200);
  return ((await response.json()) as { result: ToolResult }).result;
}

const sample = { account: "Karachi Foods", type: "call", text: "Ali wants a price list." };

describe("server", () => {
  it("builds a new server on every call", () => {
    expect(createServer()).not.toBe(createServer());
  });
});

describe("notes tools", () => {
  it("creates, reads and deletes a note", async () => {
    const created = await call("create_note", { ...sample, followUpOn: "2026-12-04" });
    const { id } = created.structuredContent;

    const read = await call("get_note", { id });
    expect(read.structuredContent).toMatchObject({ ...sample, followUpOn: "2026-12-04" });

    const deleted = await call("delete_note", { id });
    expect(deleted.structuredContent.deleted.id).toBe(id);

    const gone = await call("get_note", { id });
    expect(gone.isError).toBe(true);
    expect(gone.content[0]?.text).toContain("list_notes");
  });

  it("filters by account and pages from newest to oldest", async () => {
    for (const text of ["first", "second", "third"]) {
      await call("create_note", { ...sample, account: "Paging Traders", text });
      // Notes made in the same millisecond have no defined order.
      await new Promise((resolve) => setTimeout(resolve, 5));
    }

    const page1 = await call("list_notes", { account: "paging", limit: 2 });
    const page2 = await call("list_notes", {
      account: "paging",
      limit: 2,
      cursor: page1.structuredContent.nextCursor,
    });

    const previews = [page1, page2].flatMap((page) =>
      page.structuredContent.notes.map((n: { preview: string }) => n.preview),
    );
    expect(previews).toEqual(["third", "second", "first"]);
    expect(page2.structuredContent.nextCursor).toBeUndefined();
  });

  it("treats blank optional fields as left out", async () => {
    await call("create_note", { ...sample, followUpOn: "" });
    const listed = await call("list_notes", { account: "", type: "", cursor: "" });

    expect(listed.isError).toBeFalsy();
    expect(listed.structuredContent.notes.length).toBeGreaterThan(0);
  });

  it("saves a note with a long, multi-byte name and text", async () => {
    // The summary must still fit KV's 1024-byte metadata limit.
    const created = await call("create_note", {
      account: "ک".repeat(100),
      type: "other",
      text: "😀".repeat(1000),
    });
    expect(created.isError).toBeFalsy();
  });

  it.each([
    ["an unknown type", { ...sample, type: "visit" }],
    ["an empty account", { ...sample, account: "  " }],
    ["text over the limit", { ...sample, text: "x".repeat(2001) }],
    ["a date that doesn't exist", { ...sample, followUpOn: "2026-02-30" }],
  ])("rejects %s", async (_label, args) => {
    const result = await call("create_note", args);
    expect(result.isError).toBe(true);
  });

  it("explains how to fix a badly formed id", async () => {
    const result = await call("get_note", { id: "karachi" });

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("list_notes");
  });
});
