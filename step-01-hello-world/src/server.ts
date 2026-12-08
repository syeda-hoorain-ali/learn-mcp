import { McpServer } from "@modelcontextprotocol/server";
import { SERVER_ICONS, SERVER_TITLE } from "./brand";
import { registerGetTime } from "./tools/get-time";
import { registerGreet } from "./tools/greet";

// The factory: a fresh server for each request, so two requests can never see
// each other's data.
export function createServer(): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-01", version: "0.1.0", title: SERVER_TITLE, icons: SERVER_ICONS });

  registerGreet(server);
  registerGetTime(server);

  return server;
}
