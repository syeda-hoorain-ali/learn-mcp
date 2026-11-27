import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createServer } from "../src/server";

const PROTOCOL_VERSION = "2026-07-28";

interface ToolResponse<T> {
  id: number;
  result: { structuredContent: T };
}

// A raw 2026-07-28 request, so you can see what a client really sends. There is
// no handshake: each request carries its own protocol version and capabilities.
function callTool(
  id: number,
  tool: string,
  args: Record<string, string>,
): Promise<Response> {
  return exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      // The handler rejects a localhost request without a matching Host header.
      // Real HTTP clients always send one, but an in-process fetch doesn't.
      host: "localhost",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": PROTOCOL_VERSION,
      "mcp-method": "tools/call",
      "mcp-name": tool,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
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
}

describe("stateless /mcp", () => {
  it.each([
    ["no timezone", {}],
    ["an empty timezone", { timezone: "" }],
    ["a blank timezone", { timezone: "   " }],
  ])("get_time uses UTC when given %s", async (_label, args) => {
    const response = await callTool(1, "get_time", args);
    const reply = (await response.json()) as ToolResponse<{ timezone: string }>;

    expect(reply.result.structuredContent.timezone).toBe("UTC");
  });

  // Our tools finish instantly, so the concurrent calls below can pass even if
  // every request shared one server. This checks the factory directly.
  it("builds a new server on every call", () => {
    expect(createServer()).not.toBe(createServer());
  });

  it("answers 20 concurrent greet calls, each with its own name", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `Customer ${i + 1}`);

    // All 20 requests are started before any of them is awaited.
    const replies = await Promise.all(
      names.map(async (name, id) => {
        const response = await callTool(id, "greet", { name });
        expect(response.status).toBe(200);
        return (await response.json()) as ToolResponse<{ greeting: string }>;
      }),
    );

    replies.forEach((reply, i) => {
      expect(reply.id).toBe(i);
      expect(reply.result.structuredContent.greeting).toBe(
        `Hello, ${names[i]}! Welcome to Stockroom.`,
      );
    });
  });
});
