import { McpServer } from "@modelcontextprotocol/server";
import { SERVER_ICONS, SERVER_TITLE } from "./brand";
import { env } from "cloudflare:workers";
import { registerSummarizeNotes } from "./prompts/summarize-notes";
import { registerNoteResources } from "./resources/notes";
import { registerCreateNote } from "./tools/create-note";
import { registerDeleteNote } from "./tools/delete-note";
import { registerGetNote } from "./tools/get-note";
import { registerListNotes } from "./tools/list-notes";

// The factory: a fresh server for each request. Nothing is kept between calls
// here, so the notes live in KV.
//
// onNoteListChanged is called after a note is created or deleted. This server
// object lasts for one request, so it can't reach a client that is listening on
// another request. The handler can, which is why index.ts passes this in.
// It is best-effort: only clients listening on the same copy of the Worker hear
// it (see index.ts). A client should read resources/list again when it needs
// the current notes, not wait for this notice.
export function createServer(onNoteListChanged: () => void): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-03", version: "0.1.0", title: SERVER_TITLE, icons: SERVER_ICONS });

  // Tools: the model decides when to call them.
  registerListNotes(server, env.NOTES);
  registerGetNote(server, env.NOTES);
  registerCreateNote(server, env.NOTES, onNoteListChanged);
  registerDeleteNote(server, env.NOTES, onNoteListChanged);

  // Resources: the app or the user decides what to attach.
  registerNoteResources(server, env.NOTES);

  // Prompts: the user picks one.
  registerSummarizeNotes(server);

  return server;
}
