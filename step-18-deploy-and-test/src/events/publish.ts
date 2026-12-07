// Gets events from the outbox to subscribers, through their own queue.
//
//   publish  reads a company's unpublished events and queues one delivery for
//            each subscription that wants each of them. It acts for no user.
//   deliver  calls one subscriber's web address with one event. It acts for the
//            subscriber, so their membership is read again just before.
//
// A slow or broken address holds up only its own delivery message.
import { z } from "zod";
import { span } from "../observability";
import { resolveTenant } from "../tenant";
import { tenantEnvelope, tenantKey, tenantObjectName, type TenantEnvelope } from "../tenancy/names";
import { databaseFor, directory } from "../tenancy/router";
import { eventById, markPublished, unpublished } from "./outbox";
import { sendSigned } from "./webhook";

const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const envelope = { orgId: id, userId: id, requestId: id };

export const eventMessage = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("publish"), ...envelope }),
  z.strictObject({ kind: z.literal("deliver"), ...envelope, subscriptionId: id, eventId: z.uuid() }),
]);
export type EventMessage = z.infer<typeof eventMessage>;

/** How long after a change the safety message looks at the outbox. */
export const SAFETY_DELAY_SECONDS = 30;
const PAGE = 20;

async function send(env: Env, message: EventMessage, delaySeconds = 0): Promise<void> {
  try {
    await span("queue.send", { queue: "events", kind: message.kind }, () =>
      env.EVENT_QUEUE.send(message, delaySeconds ? { delaySeconds } : undefined),
    );
  } catch (error) {
    // The event stays in the outbox. The safety message, or the next change, sends it.
    console.error(`${tenantKey(message, "events")} could not queue ${message.kind}: ${(error as Error).name}`);
  }
}

/**
 * Wraps a change that may write events. A delayed message is queued first, so
 * the events are found even if sending right after the commit fails, or the
 * Worker stops in between. No timer has to wake the database to look.
 */
export async function announcing<Result>(
  env: Env,
  who: { orgId: string; userId: string },
  change: () => Promise<Result>,
): Promise<Result> {
  const message: EventMessage = { kind: "publish", ...tenantEnvelope(who) };
  await send(env, message, SAFETY_DELAY_SECONDS);
  const result = await change();
  await send(env, message);
  return result;
}

const companyDatabase = async (env: Env, orgId: string) =>
  databaseFor(env, { orgId, ...(await directory.placementOf(env, orgId)) });

export function deliveryMessage(who: TenantEnvelope, subscriptionId: string, eventId: string): EventMessage {
  return { kind: "deliver", orgId: who.orgId, userId: who.userId, requestId: who.requestId, subscriptionId, eventId };
}

async function publish(env: Env, message: EventMessage): Promise<string> {
  const { orgId, requestId } = message;
  const database = await companyDatabase(env, orgId);
  const events = await database((query) => unpublished(query, orgId, PAGE));
  if (!events.length) return "nothing to publish";
  // Today's members only, so someone removed gets nothing more. Subscriptions
  // live in each user's own object, so every member's is asked.
  const { results } = await env.AUTH_DB.prepare('SELECT "userId" FROM "member" WHERE "organizationId" = ? LIMIT 200')
    .bind(orgId)
    .all<{ userId: string }>();
  let queued = 0;
  for (const { userId } of results) {
    const subscriptions = await env.USER_STATE.getByName(tenantObjectName({ orgId, userId })).subscriptions();
    for (const subscription of subscriptions) {
      for (const event of events) {
        if (event.name !== subscription.name || BigInt(event.cursor) <= BigInt(subscription.since)) continue;
        // Not caught: if it fails, nothing is marked and the whole page is tried again.
        await env.EVENT_QUEUE.send(deliveryMessage({ orgId, userId, requestId }, subscription.id, event.eventId));
        queued++;
      }
    }
  }
  await database((query) => markPublished(query, orgId, events.map((e) => e.eventId)));
  if (events.length === PAGE) await env.EVENT_QUEUE.send(message);
  return `published ${events.length}, queued ${queued}`;
}

type Delivery = Extract<EventMessage, { kind: "deliver" }>;

/** Returns what happened, or throws to have the queue try again. */
async function deliver(env: Env, message: Delivery): Promise<string> {
  const { orgId, userId, subscriptionId, eventId } = message;
  const state = env.USER_STATE.getByName(tenantObjectName({ orgId, userId }));
  // Read now: the subscriber may have been removed since they subscribed.
  const tenant = await resolveTenant(env, { sub: userId, org_id: orgId });
  if (!tenant) {
    await state.removeSubscription(subscriptionId);
    return "dropped: no longer a member";
  }
  const subscription = await state.getSubscription(subscriptionId);
  if (!subscription) return "dropped: no such subscription";
  const event = await databaseFor(env, tenant)((query) => eventById(query, orgId, eventId));
  if (!event || event.name !== subscription.name) return "dropped: no such event";
  const threshold =
    event.name === "sales.threshold_reached" ? `${event.data.month}:${event.data.threshold}` : undefined;
  if (await state.alreadySent(subscriptionId, eventId, threshold)) return "ignored: already delivered";
  const reply = await sendSigned(
    { url: subscription.url, secret: subscription.secret, subscriptionId },
    // The same id on every attempt, so the receiver can drop a copy too.
    event.eventId,
    event,
  );
  if (typeof reply !== "string") {
    if (reply.ok) {
      await state.markSent(subscriptionId, eventId, threshold);
      return "delivered";
    }
    // The receiver says to stop.
    if (reply.status === 410) {
      await state.removeSubscription(subscriptionId);
      return "unsubscribed by the receiver";
    }
    if (reply.status === 413) return "dropped: too large for the receiver";
  }
  throw new Error(typeof reply === "string" ? reply : `http_${reply.status}`);
}

export async function consumeEvents(batch: MessageBatch<unknown>, env: Env): Promise<void> {
  for (const message of batch.messages) {
    const parsed = eventMessage.safeParse(message.body);
    if (!parsed.success) {
      console.error(`Dropped a message that isn't about events: ${message.id}`);
      message.ack();
      continue;
    }
    const log = tenantKey(parsed.data, "events", parsed.data.requestId);
    try {
      const outcome = await (parsed.data.kind === "publish" ? publish(env, parsed.data) : deliver(env, parsed.data));
      console.log(`${log} ${outcome}`);
      message.ack();
    } catch (error) {
      // Only the error's kind: a message could quote a row or an address.
      const { code, message: text, name } = error as { code?: string; message?: string; name?: string };
      const reason = /^[a-z0-9_]+$/.test(text ?? "") ? text : (code ?? name ?? "unknown error");
      console.error(`${log} attempt ${message.attempts} failed: ${reason}`);
      // Longer each time: 30 seconds, then 1, 2 and 4 minutes.
      message.retry({ delaySeconds: 30 * 2 ** Math.min(message.attempts - 1, 3) });
    }
  }
}
