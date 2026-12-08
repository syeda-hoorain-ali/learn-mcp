import { McpServer, type AuthInfo } from "@modelcontextprotocol/server";
import { SERVER_ICONS, SERVER_TITLE } from "./brand";
import { env } from "cloudflare:workers";
import { registerSummarizeNotes } from "./prompts/summarize-notes";
import { registerNoteResources } from "./resources/notes";
import { noteScope, type Tenant } from "./tenant";
import { registerCreateNote } from "./tools/create-note";
import { registerDeleteNote } from "./tools/delete-note";
import { registerGetNote } from "./tools/get-note";
import { registerListCompanyMembers } from "./tools/list-company-members";
import { registerListNotes } from "./tools/list-notes";

/** The tenant that index.ts verified for this request. */
export function tenantFrom(authInfo: AuthInfo | undefined): Tenant {
  const tenant = authInfo?.extra?.tenant as Tenant | undefined;
  // Fail closed: a request that skipped the check gets no server at all.
  if (!tenant) throw new Error("No verified tenant for this request");
  return tenant;
}

// The factory: a fresh server for each request, built for one user in one
// company. Nothing is kept between calls.
//
// Step 3 told listening clients when the note list changed. That message went to
// every listener, including other companies', so it is gone.
export function createServer(tenant: Tenant): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-04", version: "0.1.0", title: SERVER_TITLE, icons: SERVER_ICONS });
  const notes = noteScope(env.NOTES, tenant);

  // Tools: the model decides when to call them.
  registerListNotes(server, notes);
  registerGetNote(server, notes);
  registerCreateNote(server, notes);
  registerDeleteNote(server, notes);
  registerListCompanyMembers(server, env.AUTH_DB, tenant);

  // Resources: the app or the user decides what to attach.
  registerNoteResources(server, notes);

  // Prompts: the user picks one.
  registerSummarizeNotes(server);

  return server;
}
