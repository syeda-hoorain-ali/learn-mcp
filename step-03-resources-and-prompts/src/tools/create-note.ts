import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  accountName,
  blankAsMissing,
  MAX_TEXT_LENGTH,
  note,
  noteType,
} from "../notes/schema";
import { createNote } from "../notes/store";
import { storageError } from "./results";

export function registerCreateNote(
  server: McpServer,
  kv: KVNamespace,
  onNoteListChanged: () => void,
): void {
  server.registerTool(
    "create_note",
    {
      title: "Save an account note",
      description:
        "Save a new note about a customer account, such as what happened on a call or a promised follow-up. Use it only when the user asks to record, save or remember something. Each call creates a new note.",
      inputSchema: z.object({
        account: accountName
          .min(1)
          .describe("The customer company, for example 'Karachi Foods'."),
        type: noteType.describe("What the note records. Use 'other' if none fits."),
        text: z
          .string()
          .trim()
          .min(1)
          .max(MAX_TEXT_LENGTH)
          .describe("The note, in the user's words. Don't add facts they didn't give."),
        followUpOn: z
          .preprocess(blankAsMissing, z.iso.date().optional())
          .describe(
            "Follow-up date as YYYY-MM-DD, if the user gave one. For a day such as 'Friday', work out the date first, and ask if unsure.",
          ),
      }),
      outputSchema: note,
      // It adds data but never changes or removes anything.
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (input) => {
      try {
        const created = await createNote(kv, input);
        // There is a new note:// resource, so tell listening clients.
        onNoteListChanged();
        return {
          content: [
            {
              type: "text",
              text: [
                `Saved note ${created.id} for ${created.account} (${created.type})${created.followUpOn ? `, follow up on ${created.followUpOn}` : ""}: ${created.text}`,
                // KV is eventually consistent: a list straight after may not have it yet.
                "This is the saved note. It can take up to a minute to appear in list_notes and resources/list, so don't list again to check.",
              ].join("\n"),
            },
          ],
          structuredContent: created,
        };
      } catch (error) {
        return storageError("save the note", error);
      }
    },
  );
}
