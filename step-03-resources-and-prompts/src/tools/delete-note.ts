import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { note, noteId } from "../notes/schema";
import { deleteNote } from "../notes/store";
import { noteNotFound, storageError } from "./results";

export function registerDeleteNote(
  server: McpServer,
  kv: KVNamespace,
  onNoteListChanged: () => void,
): void {
  server.registerTool(
    "delete_note",
    {
      title: "Delete a note",
      description:
        "Permanently delete one account note by its id. This can't be undone. Use it only when the user clearly asks to delete a note. If more than one note could be meant, show them and ask which.",
      inputSchema: z.object({ id: noteId }),
      outputSchema: z.object({ deleted: note }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        // Repeating the call removes nothing more.
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ id }) => {
      try {
        const deleted = await deleteNote(kv, id);
        if (!deleted) return noteNotFound(id);
        // A note:// resource is gone, so tell listening clients.
        onNoteListChanged();
        return {
          content: [
            {
              type: "text",
              // KV is eventually consistent: a list straight after may still have it.
              text: `Deleted note ${id} for ${deleted.account}. It can still appear in list_notes and resources/list for up to a minute.`,
            },
          ],
          structuredContent: { deleted },
        };
      } catch (error) {
        return storageError("delete the note", error);
      }
    },
  );
}
