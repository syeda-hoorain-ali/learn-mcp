// A tiny raw 2026-07-28 client, shared by the tests.
import { call, connect, signUp, RESOURCE } from "./oauth";

const PROTOCOL_VERSION = "2026-07-28";

let defaultToken: Promise<string> | undefined;

// Most tests only need "some signed-in user".
export function someToken(): Promise<string> {
  defaultToken ??= signUp("default").then(async (user) => (await connect(user)).token);
  return defaultToken;
}

// Sends a request to the Worker, as a client does. Pass null to send no token.
export async function send(
  method: string,
  params: Record<string, unknown> = {},
  token?: string | null,
  /** What the app says it can do. */
  capabilities: Record<string, unknown> = {},
): Promise<Response> {
  const bearer = token === undefined ? await someToken() : token;
  // The spec repeats the tool or prompt name, or the resource URI, in a header.
  const target = params.name ?? params.uri ?? params.taskId;
  return call(RESOURCE, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": PROTOCOL_VERSION,
      "mcp-method": method,
      ...(typeof target === "string" ? { "mcp-name": target } : {}),
      ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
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
          "io.modelcontextprotocol/clientCapabilities": capabilities,
        },
      },
    }),
  });
}

export interface RpcReply {
  result?: any; // any: each method returns a different shape.
  error?: { code: number; message: string };
}

export async function rpc(
  method: string,
  params: Record<string, unknown> = {},
  token?: string,
  capabilities?: Record<string, unknown>,
): Promise<RpcReply> {
  const response = await send(method, params, token, capabilities);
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
  token?: string,
): Promise<ToolResult> {
  // create_purchase_order needs a key. A test that isn't about the key gets a new one.
  const withKey = name === "create_purchase_order" && !("idempotency_key" in args) ? { ...args, idempotency_key: crypto.randomUUID() } : args;
  const { result } = await rpc("tools/call", { name, arguments: withKey }, token);
  return result;
}

/**
 * Calls a tool that asks for confirmation, and confirms it the plain two-call
 * way, as a person would by typing the word. For tests that are about something
 * other than the confirmation.
 */
export async function callConfirmed(
  name: string,
  args: Record<string, unknown>,
  token?: string,
): Promise<ToolResult> {
  const first = await callTool(name, args, token);
  const text = first.content?.[0]?.text ?? "";
  if (!text.includes("Nothing has been done yet")) return first;
  const sealed = /confirmation_token "([^"]+)"/.exec(text)![1]!;
  const word = /type "([^"]+)" to confirm/.exec(text)![1]!;
  return callTool(name, { ...args, confirmation_token: sealed, typed_confirmation: word }, token);
}
