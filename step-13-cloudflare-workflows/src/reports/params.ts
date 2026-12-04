// What a report run is started with, and what an approval carries. Both are
// checked when they are read, as anything that arrives later should be.
import { z } from "zod";

const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);

export const yearSchema = z.number().int().min(2000).max(2100);

/** The step 7 tenant envelope, and which report to make. */
export const reportParams = z.object({
  orgId: id,
  userId: id,
  requestId: id,
  reportId: z.uuid(),
  year: yearSchema,
});
export type ReportParams = z.infer<typeof reportParams>;

export const APPROVAL = "approval";
export const approvalSchema = z.object({ approverId: id });
export type Approval = z.infer<typeof approvalSchema>;
