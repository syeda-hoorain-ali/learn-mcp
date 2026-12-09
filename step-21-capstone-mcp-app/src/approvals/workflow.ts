// A purchase order's life as a Workflow: named steps whose results are saved, so
// a crash, a redeploy or a failed step doesn't start the job again.
//
//   wait for a manager (or skip it for a small order) -> mark it sent ->
//   wait for the delivery, reminding when it is late -> add it to stock
//
// It runs with no request and no token, so before each write it checks the people
// again, and an order is only ever moved from the status it is expected to be in.
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import type { Query } from "../db";
import { readApprovalThreshold } from "../company/settings";
import { announcing } from "../events/publish";
import { resolveTenant } from "../tenant";
import { tenantKey } from "../tenancy/names";
import { databaseFor, directory } from "../tenancy/router";
import {
  APPROVAL,
  approvalSchema,
  DELIVERY,
  deliverySchema,
  poParams,
  type PoParams,
} from "./params";
import { approveOrder, endOrder, markSent, orderForRun, receiveOrder, setProgress } from "./store";

export const APPROVAL_TIMEOUT = "7 days";
/** Reminders of a late delivery before the run gives up. */
export const MAX_REMINDERS = 3;

export const STARTER_GONE = "Refused: the person who made this order is no longer a member of the company.";
export const APPROVER_NOT_ADMIN = "Refused: the person who answered is no longer a company manager.";
export const NOT_APPROVED = "Expired: no manager approved it within 7 days. Make a new order.";
export const DECLINED = "Refused by a manager.";
export const PART_NEVER_DELIVERED = "Stopped: part of the order arrived, but the rest was not recorded after three reminders. The stock that arrived is in. Check with the supplier, then make a new order for the rest.";
export const NEVER_DELIVERED = "Stopped: no delivery was recorded after three reminders. Check with the supplier, then make a new order.";

const STEP = { retries: { limit: 4, delay: "10 seconds", backoff: "exponential" }, timeout: "1 minute" } as const;

/** Reads the membership now, not as it was when the run began. */
const memberNow = (env: Env, orgId: string, userId: string) => resolveTenant(env, { sub: userId, org_id: orgId });

async function inCompanyDatabase<Result>(env: Env, orgId: string, run: (query: Query) => Promise<Result>) {
  const placement = await directory.placementOf(env, orgId);
  return databaseFor(env, { orgId, ...placement })(run);
}

/** Cloudflare keeps a step's error, and a database's message can quote a row. */
async function quietly<Result>(run: () => Promise<Result>): Promise<Result> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof NonRetryableError) throw error;
    const { code, name } = error as { code?: string; name?: string };
    throw new Error(`The database step failed: ${code ?? name ?? "unknown error"}`);
  }
}

export async function runOrder(env: Env, params: PoParams, step: WorkflowStep): Promise<{ status: string }> {
  const { orgId, userId, poId } = params;
  const log = tenantKey(params, "po", String(poId), params.requestId);
  let current = "";
  const named = <Result extends Rpc.Serializable<Result>>(name: string, run: () => Promise<Result>) => {
    current = name;
    return step.do(name, STEP, () => quietly(run));
  };
  const read = (run: (query: Query) => Promise<unknown>) => inCompanyDatabase(env, orgId, run);
  // A change that raises events: they are queued for publishing around it.
  const write = <Result>(run: (query: Query) => Promise<Result>) =>
    announcing(env, { orgId, userId }, () => inCompanyDatabase(env, orgId, run));
  const statusNow = async () => (await inCompanyDatabase(env, orgId, (query) => orderForRun(query, orgId, poId)))?.status ?? "missing";

  try {
    // Reads, and a progress line, so running it again changes nothing.
    const start = await named("start", async () => {
      if (!(await memberNow(env, orgId, userId))) {
        await write((query) => endOrder(query, orgId, poId, "refused", STARTER_GONE));
        return { ok: false, small: false, leadDays: 0 };
      }
      return inCompanyDatabase(env, orgId, async (query) => {
        // The order must be this company's, made by this user, and carry this run.
        const order = await orderForRun(query, orgId, poId);
        if (!order || order.run_id !== params.runId || order.created_by !== userId) {
          throw new NonRetryableError("No such order for this company and user");
        }
        const threshold = await readApprovalThreshold(query, orgId);
        // Under the amount, no manager is needed.
        return { ok: true, small: threshold > 0 && order.total < threshold, leadDays: order.lead_days };
      });
    });
    if (!start.ok) return { status: "refused" };

    if (start.small) {
      // Approved by the company's own rule, not by a person.
      await named("approve: under the approval amount", async () => {
        const memberStill = await memberNow(env, orgId, userId);
        await write(async (query) => {
          const order = await orderForRun(query, orgId, poId);
          if (!memberStill) await endOrder(query, orgId, poId, "refused", STARTER_GONE);
          else if (order) await approveOrder(query, orgId, order, null);
        });
        return true;
      });
    } else {
      // The run sleeps here, using no CPU, until approve_purchase_order sends the event.
      current = "wait for approval";
      let sent: unknown;
      try {
        const event = await step.waitForEvent("wait for approval", { type: APPROVAL, timeout: APPROVAL_TIMEOUT });
        sent = event.payload;
      } catch (error) {
        console.log(`${log} no approval: ${(error as Error).name}`);
        await named("mark expired", async () => {
          await write((query) => endOrder(query, orgId, poId, "expired", NOT_APPROVED));
          return true;
        });
        return { status: "expired" };
      }
      const answer = approvalSchema.parse(sent);
      // Both people are checked again right before approving. The update only
      // matches an order still waiting, so a repeat approves nothing twice.
      await named("answer", async () => {
        const approver = await memberNow(env, orgId, answer.approverId);
        const starter = await memberNow(env, orgId, userId);
        await write(async (query) => {
          const order = await orderForRun(query, orgId, poId);
          if (approver?.role !== "admin") await endOrder(query, orgId, poId, "refused", APPROVER_NOT_ADMIN);
          else if (!starter) await endOrder(query, orgId, poId, "refused", STARTER_GONE);
          else if (!answer.approved) {
            await endOrder(query, orgId, poId, "refused", answer.note ? `${DECLINED} "${answer.note}"` : DECLINED);
          } else if (order) await approveOrder(query, orgId, order, answer.approverId);
        });
        return true;
      });
    }
    if ((await named("check approved", async () => ({ status: await statusNow() }))).status !== "approved") {
      return { status: await statusNow() };
    }

    // Marked as sent. Nothing is emailed from here: the supplier's address is on the order.
    await named("send", async () => {
      const memberStill = await memberNow(env, orgId, userId);
      await write(async (query) => {
        const order = await orderForRun(query, orgId, poId);
        if (!memberStill) await endOrder(query, orgId, poId, "refused", STARTER_GONE);
        else if (order) await markSent(query, orgId, poId, order.supplier);
      });
      return true;
    });

    // Waits for the goods. Each time the supplier's lead time passes with nothing
    // recorded, a reminder goes into the order's progress. A delivery may bring only
    // part of the order, and then the run waits again for the rest. Step names count
    // up through all the rounds, so a run started before this change keeps its names.
    const wait = `${Math.max(1, start.leadDays)} days` as const;
    let waits = 0;
    for (let round = 0; ; round++) {
      let delivered: unknown = null;
      for (let reminder = 0; reminder <= MAX_REMINDERS; reminder++) {
        waits++;
        current = `wait for delivery ${waits}`;
        try {
          const event = await step.waitForEvent(`wait for delivery ${waits}`, { type: DELIVERY, timeout: wait });
          delivered = event.payload;
          break;
        } catch (error) {
          console.log(`${log} no delivery yet: ${(error as Error).name}`);
          if (reminder === MAX_REMINDERS) break;
          await named(`remind ${waits}`, async () => {
            await read((query) =>
              setProgress(query, orgId, poId, `Late: no delivery after ${(reminder + 1) * Math.max(1, start.leadDays)} days. Reminder ${reminder + 1} of ${MAX_REMINDERS}.`),
            );
            return true;
          });
        }
      }
      if (delivered === null) {
        await named(round === 0 ? "mark never delivered" : `mark rest never delivered ${round}`, async () => {
          await write((query) => endOrder(query, orgId, poId, "failed", round === 0 ? NEVER_DELIVERED : PART_NEVER_DELIVERED));
          return true;
        });
        return { status: "failed" };
      }
      const delivery = deliverySchema.parse(delivered);

      // The person who recorded it is checked again before stock changes.
      const status = await named(round === 0 ? "receive" : `receive ${round}`, async () => {
        const recorder = await memberNow(env, orgId, delivery.userId);
        return write(async (query) => {
          const order = await orderForRun(query, orgId, poId);
          if (!recorder) await endOrder(query, orgId, poId, "refused", "Refused: the person who recorded the delivery is no longer a member of the company.");
          else if (order) await receiveOrder(query, orgId, order, delivery.userId, delivery.lines, delivery.deliveryId);
          return { status: (await orderForRun(query, orgId, poId))?.status ?? "missing" };
        });
      });
      // Still sent means only part has arrived: wait for the rest.
      if (status.status !== "sent") return status;
    }
  } catch (error) {
    // A step ran out of retries. Say where, so the user knows what to do.
    const failedAt = current;
    console.error(`${log} failed at "${failedAt}"`);
    await step.do("record failure", STEP, () =>
      quietly(async () => {
        const reason = `Failed at the step "${failedAt}", even after retries. Make a new order.`;
        await write((query) => endOrder(query, orgId, poId, "failed", reason));
        return true;
      }),
    );
    throw error;
  }
}

export class ApprovePurchaseOrder extends WorkflowEntrypoint<Env, PoParams> {
  override async run(event: WorkflowEvent<PoParams>, step: WorkflowStep) {
    const params = poParams.safeParse(event.payload);
    // It would be just as wrong next time.
    if (!params.success) throw new NonRetryableError("These aren't a purchase order's parameters");
    return runOrder(this.env, params.data, step);
  }
}
