import { McpServer } from "@modelcontextprotocol/server";
import { SERVER_ICONS, SERVER_TITLE } from "./brand";
import { env } from "cloudflare:workers";
import { registerCreateNote } from "./tools/create-note";
import { registerDeleteNote } from "./tools/delete-note";
import { registerGetNote } from "./tools/get-note";
import { registerListNotes } from "./tools/list-notes";

// The factory: a fresh server for each request. Nothing is kept between calls
// here, so the notes live in KV.
export function createServer(): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-02", version: "0.1.0", title: SERVER_TITLE, icons: SERVER_ICONS });

  registerListNotes(server, env.NOTES);
  registerGetNote(server, env.NOTES);
  registerCreateNote(server, env.NOTES);
  registerDeleteNote(server, env.NOTES);

  return server;
}
