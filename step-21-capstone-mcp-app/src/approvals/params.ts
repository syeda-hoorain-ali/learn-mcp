// What an approval run is started with, and what the people who move it along
// send it. Everything is checked when it is read, as anything that arrives later
// should be.
import { z } from "zod";

const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);

/** The tenant envelope, and which purchase order the run looks after. */
export const poParams = z.object({
  orgId: id,
  userId: id,
  requestId: id,
  poId: z.number().int().min(1).max(2_000_000_000),
  runId: z.uuid(),
});
export type PoParams = z.infer<typeof poParams>;

/** Sent by approve_purchase_order. The run checks the approver is still an admin. */
export const APPROVAL = "approval";
export const approvalSchema = z.object({ approverId: id, approved: z.boolean(), note: z.string().max(200).optional() });
export type Approval = z.infer<typeof approvalSchema>;

/** Sent by record_delivery. The run checks the person is still a member. */
export const DELIVERY = "delivery";
/** With no lines, everything still outstanding arrived. With lines, only those units did. */
export const deliveryLine = z.strictObject({ sku: z.string().min(1).max(40), quantity: z.number().int().min(1).max(100_000) });
export const deliverySchema = z.object({ userId: id, deliveryId: z.uuid().optional(), lines: z.array(deliveryLine).max(50).optional() });
export type DeliveryLine = z.infer<typeof deliveryLine>;
export type Delivery = z.infer<typeof deliverySchema>;
