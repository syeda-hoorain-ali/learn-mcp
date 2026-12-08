// What travels on the queue: the step 7 tenant envelope, the import and some of
// its rows. The consumer trusts none of it until it has checked the database.
import { z } from "zod";

/** Rows in one message. */
export const ROWS_PER_MESSAGE = 50;

const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);

export const importMessage = z.strictObject({
  orgId: id,
  userId: id,
  requestId: id,
  importId: z.uuid(),
  rows: z
    .array(z.strictObject({ n: z.number().int().min(1).max(500), fields: z.array(z.string()).max(500) }))
    .min(1)
    .max(ROWS_PER_MESSAGE),
});

export type ImportMessage = z.infer<typeof importMessage>;
