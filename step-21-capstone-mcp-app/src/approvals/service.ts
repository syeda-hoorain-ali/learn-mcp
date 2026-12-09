// What can be done with a purchase order's run, for one signed-in user. The tools
// go through here, so they can't disagree about who may do what.
import { span } from "../observability";
import type { Tenant } from "../tenant";
import { tenantEnvelope, tenantKey } from "../tenancy/names";
import type { InventoryDatabase } from "../tools/database";
import { APPROVAL, DELIVERY, type Approval, type Delivery, type DeliveryLine, type PoParams } from "./params";
import { attachRun, endOrder, orderForRun, type RunOrder } from "./store";

// States of a run that will never move again.
const DEAD = new Set(["errored", "terminated"]);
const STOPPED = "The run stopped before finishing. Make a new order.";
export const CANCELLED = "Cancelled at the user's request.";
const NO_RUN = "Its run never started. Make a new order.";
// An order is saved just before its run is created, so a run that is missing a
// moment after the order was saved is not yet a lost one.
const GRACE_MS = 60_000;

/** The run couldn't be created. The order is already marked failed. */
export class RunNotStarted extends Error {}

export interface ApprovalService {
  /** Starts the run for a new order. */
  start(poId: number): Promise<void>;
  /** An order's state, corrected if its run has died without saying so. */
  look(poId: number): Promise<RunOrder | null>;
  /** Passes a manager's answer to the waiting run. */
  answer(order: RunOrder, approved: boolean, note?: string): Promise<void>;
  /** Passes a recorded delivery to the waiting run. */
  deliver(order: RunOrder, lines?: DeliveryLine[]): Promise<void>;
  /** Stops an order that is still on its way. */
  cancel(order: RunOrder, reason?: string): Promise<boolean>;
}

export function approvalService(
  db: InventoryDatabase,
  tenant: Tenant,
  workflow: Workflow<PoParams>,
): ApprovalService {
  const { orgId, userId } = tenant;
  const logFailure = (what: string, error: unknown) =>
    console.error(`${tenantKey(tenant, "error")} Could not ${what}: ${(error as Error).name}`);

  async function cancel(order: RunOrder, reason = CANCELLED): Promise<boolean> {
    // The order is closed first: from here on nothing can move it.
    const closed = await db((query) => endOrder(query, orgId, order.po_id, "cancelled", reason));
    if (!closed) return false;
    if (order.run_id) {
      try {
        await (await workflow.get(order.run_id)).terminate();
      } catch (error) {
        // It may have just ended by itself. Either way it can't write any more.
        logFailure("terminate a run", error);
      }
    }
    return true;
  }

  async function look(poId: number): Promise<RunOrder | null> {
    const found = await db((query) => orderForRun(query, orgId, poId));
    if (!found || !found.run_id || !["pending_approval", "approved", "sent"].includes(found.status)) return found;
    try {
      // Only reached for a run id this company's rows hold.
      const { status } = await (await workflow.get(found.run_id)).status();
      if (!DEAD.has(status)) return found;
    } catch (error) {
      // A run that doesn't exist will never move: the Worker stopped between
      // saving the order and creating the run. Any other error may pass.
      const lost = String((error as Error).message).includes("not_found");
      if (!lost) {
        logFailure("read a run", error);
        return found;
      }
      const [created] = await db((query) =>
        query("SELECT created_at::text AS at FROM purchase_orders WHERE org_id = $1 AND po_id = $2::int", [orgId, poId]),
      );
      if (Date.now() - Date.parse(String(created?.at)) < GRACE_MS) return found;
      await db((query) => endOrder(query, orgId, poId, "failed", NO_RUN));
      return db((query) => orderForRun(query, orgId, poId));
    }
    await db((query) => endOrder(query, orgId, poId, "failed", STOPPED));
    return db((query) => orderForRun(query, orgId, poId));
  }

  return {
    cancel,
    look,

    async start(poId) {
      const runId = crypto.randomUUID();
      // Recorded first, so the run always finds its order carrying its id.
      const attached = await db((query) => attachRun(query, orgId, poId, runId));
      if (!attached) return;
      try {
        await span("workflow.create", { workflow: "purchase-order" }, () =>
          workflow.create({ id: runId, params: { ...tenantEnvelope(tenant), poId, runId } }),
        );
      } catch (error) {
        logFailure("start an approval run", error);
        await db((query) => endOrder(query, orgId, poId, "failed", "Its run couldn't be started. Make a new order.")).catch(() => {});
        throw new RunNotStarted();
      }
    },

    async answer(order, approved, note) {
      // Who answered comes from the verified sign-in. The run checks them again.
      const payload: Approval = { approverId: userId, approved, ...(note ? { note } : {}) };
      await (await workflow.get(order.run_id!)).sendEvent({ type: APPROVAL, payload });
    },

    async deliver(order, lines) {
      // The id lets the run recognise this delivery if a step is retried after it committed.
      const payload: Delivery = { userId, deliveryId: crypto.randomUUID(), ...(lines ? { lines } : {}) };
      await (await workflow.get(order.run_id!)).sendEvent({ type: DELIVERY, payload });
    },
  };
}
