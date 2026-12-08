import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  accountName,
  blankAsMissing,
  noteId,
  NOTE_TYPES,
  noteSummary,
} from "../notes/schema";
import { listNotes } from "../notes/store";
import type { NoteScope } from "../tenant";
import { storageError } from "./results";

export function registerListNotes(server: McpServer, notes: NoteScope): void {
  server.registerTool(
    "list_notes",
    {
      title: "List account notes",
      description:
        "List sales account notes, newest first, with a short preview of each. Use it to find notes about a customer, to see recent activity, or to get a note's id before get_note or delete_note. Notes are kept in storage that takes up to a minute to update everywhere, so a note saved or deleted in the last minute may not show the change yet. Trust what create_note or delete_note returned instead of listing again to check.",
      inputSchema: z.object({
        account: accountName
          .optional()
          .describe("Only notes whose customer name contains this text, ignoring case."),
        type: z
          .preprocess(blankAsMissing, z.enum(NOTE_TYPES).optional())
          .describe("Only notes of this type."),
        limit: z.number().int().min(1).max(50).default(10).describe("How many to return."),
        cursor: z
          .preprocess(blankAsMissing, noteId.optional())
          .describe("nextCursor from the previous call, to get older notes."),
      }),
      outputSchema: z.object({
        notes: z.array(noteSummary),
        nextCursor: z.string().optional(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ account, type, limit, cursor }) => {
      try {
        const result = await listNotes(notes, { account, type, limit, after: cursor });
        // The date lets the model pick out recent notes, as summarize_notes asks.
        const lines = result.notes.map(
          (n) =>
            `- [${n.id}] ${n.account} (${n.type}, ${n.createdAt.slice(0, 10)}): ${n.preview}`,
        );
        const more = result.nextCursor
          ? `\nMore notes exist. Pass cursor "${result.nextCursor}" for the next page.`
          : "";
        const text = lines.length
          ? `${lines.length} note(s):\n${lines.join("\n")}${more}`
          : "No matching notes.";
        return { content: [{ type: "text", text }], structuredContent: result };
      } catch (error) {
        return storageError("list the notes", error);
      }
    },
  );
}
