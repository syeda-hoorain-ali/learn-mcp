// The queue's consumer. It runs later, with no request and no token, so it
// checks everything again before it writes.
import { announcing } from "../events/publish";
import { planAllows } from "../state/company-usage";
import { resolveTenant } from "../tenant";
import { tenantKey } from "../tenancy/names";
import { databaseFor, directory } from "../tenancy/router";
import { importMessage, type ImportMessage } from "./message";
import { failRows, refuseImport, saveRows } from "./store";

const RETRY_AFTER_SECONDS = 30;

export const NO_LONGER_MEMBER =
  "Stopped: the user who started this import is no longer a member of the company.";
export const NO_LONGER_ADMIN =
  "Stopped: the user who started this import is no longer a company admin, and only an admin may import.";
export const OVER_PLAN =
  "Stopped: the company's plan changed and this month's imported rows are now over its limit, so the remaining rows were not saved.";
export const GAVE_UP = "not saved: its batch still failed after every retry; import this row again";

/** Rows of a new message. */
async function importRows(env: Env, message: ImportMessage) {
  const { orgId, userId, importId, rows } = message;
  // Read now, not when the import began: the user may since have been removed or demoted.
  const tenant = await resolveTenant(env, { sub: userId, org_id: orgId });
  // And the plan, now: a cancelled subscription stops batches still queued.
  const withinPlan = tenant?.role === "admin" && (await planAllows(env, orgId, "importRows"));
  if (!tenant || tenant.role !== "admin" || !withinPlan) {
    const database = databaseFor(env, { orgId, ...(await directory.placementOf(env, orgId)) });
    const reason = !tenant ? NO_LONGER_MEMBER : tenant.role !== "admin" ? NO_LONGER_ADMIN : OVER_PLAN;
    await database((query) => refuseImport(query, orgId, userId, importId, reason));
    return "refused";
  }
  return announcing(env, message, () => databaseFor(env, tenant)((query) => saveRows(query, orgId, userId, importId, rows)));
}

/** Rows of a message that ran out of retries: record that, so the import still finishes. */
async function giveUp(env: Env, message: ImportMessage) {
  const { orgId, userId, importId, rows } = message;
  const database = databaseFor(env, { orgId, ...(await directory.placementOf(env, orgId)) });
  return database((query) => failRows(query, orgId, userId, importId, rows, GAVE_UP));
}

export async function consumeImports(batch: MessageBatch<unknown>, env: Env): Promise<void> {
  const dead = batch.queue.endsWith("-dlq");
  // One at a time, each answered by itself, so one failure doesn't repeat the others.
  for (const message of batch.messages) {
    const parsed = importMessage.safeParse(message.body);
    if (!parsed.success) {
      // It would be just as wrong next time.
      console.error(`Dropped a message that isn't an import: ${message.id}`);
      message.ack();
      continue;
    }
    const log = tenantKey(parsed.data, "import", parsed.data.importId, parsed.data.requestId);
    try {
      const outcome = await (dead ? giveUp : importRows)(env, parsed.data);
      if (outcome === "missing") console.error(`${log} no such import for this company and user`);
      else console.log(`${log} ${outcome}`);
      message.ack();
    } catch (error) {
      // Bad rows are recorded, never thrown. What lands here is a database that
      // can't be reached or a lost connection, which may well work later.
      const { code, name } = error as { code?: string; name?: string };
      console.error(`${log} attempt ${message.attempts} failed: ${code ?? name ?? "unknown error"}`);
      message.retry({ delaySeconds: RETRY_AFTER_SECONDS });
    }
  }
}
