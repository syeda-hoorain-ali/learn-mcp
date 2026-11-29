import { z } from "zod";

export const NOTE_TYPES = ["call", "meeting", "email", "task", "other"] as const;
export const MAX_ACCOUNT_LENGTH = 100;
export const MAX_TEXT_LENGTH = 2000;

export const noteType = z.enum(NOTE_TYPES);

export const accountName = z
  .string()
  .trim()
  .max(MAX_ACCOUNT_LENGTH)
  // No line breaks or other control characters in a name.
  .regex(/^[^\u0000-\u001f\u007f]*$/, "Use a single line of plain text.");

export const noteId = z
  .string()
  .trim()
  .regex(
    /^\d{13}-[0-9a-f]{8}$/,
    "Not a note id. Call list_notes and copy an id exactly.",
  )
  .describe("A note id exactly as returned by list_notes or create_note.");

export const noteSummary = z.object({
  id: z.string(),
  account: z.string(),
  type: noteType,
  preview: z.string().describe("The start of the note. Use get_note for all of it."),
  followUpOn: z.string().optional(),
  createdAt: z.string(),
});

export const note = noteSummary.omit({ preview: true }).extend({ text: z.string() });

export type Note = z.infer<typeof note>;
export type NoteSummary = z.infer<typeof noteSummary>;

// Some clients send "" for a field left blank. Treat it as left out.
export const blankAsMissing = (value: unknown) => (value === "" ? undefined : value);
