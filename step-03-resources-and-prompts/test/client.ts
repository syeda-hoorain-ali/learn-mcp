// A tiny raw 2026-07-28 client, shared by the tests.
import { exports } from "cloudflare:workers";

const PROTOCOL_VERSION = "2026-07-28";

export function mcpRequest(
  method: string,
  params: Record<string, unknown> = {},
): Request {
  // The spec repeats the tool or prompt name, or the resource URI, in a header.
  const target = params.name ?? params.uri;
  return new Request("http://localhost/mcp", {
    method: "POST",
    headers: {
      // An in-process fetch sends no Host header, which the handler requires.
      host: "localhost",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": PROTOCOL_VERSION,
      "mcp-method": method,
      ...(typeof target === "string" ? { "mcp-name": target } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
          "io.modelcontextprotocol/clientInfo": { name: "test", version: "1.0.0" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
}

// Sends a request to the Worker, as a client does.
export function send(
  method: string,
  params: Record<string, unknown> = {},
): Promise<Response> {
  return exports.default.fetch(mcpRequest(method, params));
}

export interface RpcReply {
  result?: any; // any: each method returns a different shape.
  error?: { code: number; message: string };
}

export async function rpc(
  method: string,
  params: Record<string, unknown> = {},
): Promise<RpcReply> {
  const response = await send(method, params);
  return (await response.json()) as RpcReply;
}

export interface ToolResult {
  isError?: boolean;
  content: { text: string }[];
  structuredContent?: any; // any: each tool returns a different shape.
}

export async function callTool(
  name: string,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  const { result } = await rpc("tools/call", { name, arguments: args });
  return result;
}
