// Reads the CSV a user pastes in. The tool checks the file's shape and size. The
// queue's consumer checks each row, so one bad row doesn't stop the rest.
import { z } from "zod";

export const COLUMNS = ["sku", "counted_quantity"] as const;
export const MAX_ROWS = 500;
export const MAX_CHARS = 50_000;
// Keeps a queue message of 50 rows far below the 128 KB limit.
const MAX_ROW_CHARS = 500;

export interface CsvRow {
  /** 1 is the first row under the header. */
  n: number;
  fields: string[];
}

/** Splits CSV text into records. A quoted field may hold commas, quotes ("") and line breaks. */
function records(text: string): string[][] | null {
  const all: string[][] = [];
  let record: string[] = [];
  let field = "";
  let quoted = false;
  const endRecord = () => {
    record.push(field.trim());
    // Blank lines are not rows.
    if (record.some((value) => value !== "")) all.push(record);
    record = [];
    field = "";
  };
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (quoted) {
      if (char !== '"') field += char;
      else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else quoted = false;
    } else if (char === '"' && field.trim() === "") {
      field = "";
      quoted = true;
    } else if (char === ",") {
      record.push(field.trim());
      field = "";
    } else if (char === "\n") endRecord();
    else if (char !== "\r") field += char;
  }
  if (quoted) return null;
  endRecord();
  return all;
}

export function parseCsv(text: string): { rows: CsvRow[] } | { problem: string } {
  const all = records(text.replace(/^﻿/, ""));
  if (!all) return { problem: "A quoted field is never closed. Check the double quotes." };
  const [header, ...data] = all;
  if (header?.join(",").toLowerCase() !== COLUMNS.join(",")) {
    return { problem: `The first line must be exactly: ${COLUMNS.join(",")}` };
  }
  if (!data.length) return { problem: "There are no rows under the header." };
  if (data.length > MAX_ROWS) {
    return { problem: `An import takes at most ${MAX_ROWS} rows, and this has ${data.length}. Split it.` };
  }
  const long = data.findIndex((fields) => fields.join(",").length > MAX_ROW_CHARS);
  if (long >= 0) return { problem: `Row ${long + 1} is longer than ${MAX_ROW_CHARS} characters.` };
  return { rows: data.map((fields, index) => ({ n: index + 1, fields })) };
}

const rowSchema = z.object({
  sku: z
    .string()
    .min(1, "sku is empty")
    .max(32, "sku is too long")
    .transform((value) => value.toUpperCase()),
  // The units counted on the shelf. Zero is a real count.
  counted_quantity: z
    .string()
    .regex(/^[0-9]{1,6}$/, "counted_quantity must be a whole number from 0 to 100000")
    .transform(Number)
    .refine((n) => n <= 100_000, "counted_quantity must be a whole number from 0 to 100000"),
});

export type ImportCount = z.infer<typeof rowSchema>;

export function checkRow(fields: string[]): { count: ImportCount } | { error: string } {
  if (fields.length !== COLUMNS.length) {
    return { error: `the row has ${fields.length} fields instead of ${COLUMNS.length}` };
  }
  const parsed = rowSchema.safeParse(Object.fromEntries(COLUMNS.map((c, i) => [c, fields[i]])));
  return parsed.success ? { count: parsed.data } : { error: parsed.error.issues[0]!.message };
}
