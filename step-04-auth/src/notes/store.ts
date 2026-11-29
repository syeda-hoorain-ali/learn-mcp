// Every KV read and write is here, so the tools don't need to know about keys.
// Each function takes a NoteScope, whose prefix names one user in one company, so
// there is no way to reach anyone else's notes from here.
import type { NoteScope } from "../tenant";
import type { Note, NoteSummary } from "./schema";

const PREVIEW_LENGTH = 80;
// A number larger than any millisecond timestamp we will see.
const MAX_TIME = 9_999_999_999_999;

type NoteMetadata = Omit<NoteSummary, "id">;

// KV lists keys in alphabetical order. Starting the id with "time remaining"
// makes newer notes sort first.
function newId(now: number): string {
  const inverted = String(MAX_TIME - now).padStart(13, "0");
  return `${inverted}-${crypto.randomUUID().slice(0, 8)}`;
}

function toPreview(text: string): string {
  const oneLine = text.replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim();
  // Array.from counts characters, so an emoji is never cut in half.
  const characters = Array.from(oneLine);
  return characters.length > PREVIEW_LENGTH
    ? `${characters.slice(0, PREVIEW_LENGTH - 1).join("")}…`
    : oneLine;
}

export async function createNote(
  { kv, prefix }: NoteScope,
  input: Pick<Note, "account" | "type" | "text" | "followUpOn">,
): Promise<Note> {
  const now = Date.now();
  const created: Note = {
    ...input,
    id: newId(now),
    createdAt: new Date(now).toISOString(),
  };
  // The summary is stored as key metadata (1024 bytes at most), so listing
  // notes doesn't need to read each one.
  const metadata: NoteMetadata = {
    account: created.account,
    type: created.type,
    preview: toPreview(created.text),
    followUpOn: created.followUpOn,
    createdAt: created.createdAt,
  };
  await kv.put(prefix + created.id, JSON.stringify(created), { metadata });
  return created;
}

export function getNote({ kv, prefix }: NoteScope, id: string): Promise<Note | null> {
  return kv.get<Note>(prefix + id, "json");
}

export async function deleteNote(scope: NoteScope, id: string): Promise<Note | null> {
  const existing = await getNote(scope, id);
  if (existing) await scope.kv.delete(scope.prefix + id);
  return existing;
}

export interface ListOptions {
  account?: string;
  type?: Note["type"];
  limit: number;
  /** The id of the last note on the previous page. */
  after?: string;
}

export async function listNotes(
  { kv, prefix }: NoteScope,
  { account, type, limit, after }: ListOptions,
): Promise<{ notes: NoteSummary[]; nextCursor?: string }> {
  const wanted = account?.toLowerCase();
  const matches: NoteSummary[] = [];
  let cursor: string | undefined;

  // KV can't filter, so read the keys page by page (1000 at a time) until we
  // have one more match than asked for. That extra one tells us there is more.
  // Fine for a small set of notes; step 5 moves business data to a database.
  do {
    const page: KVNamespaceListResult<NoteMetadata> = await kv.list<NoteMetadata>({
      prefix,
      cursor,
    });
    for (const key of page.keys) {
      const id = key.name.slice(prefix.length);
      const summary = key.metadata;
      if (!summary) continue;
      if (after && id <= after) continue;
      if (wanted && !summary.account.toLowerCase().includes(wanted)) continue;
      if (type && summary.type !== type) continue;
      matches.push({ id, ...summary });
      if (matches.length > limit) break;
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor && matches.length <= limit);

  const notes = matches.slice(0, limit);
  return {
    notes,
    nextCursor: matches.length > limit ? notes.at(-1)?.id : undefined,
  };
}
