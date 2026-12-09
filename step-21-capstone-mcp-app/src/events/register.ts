// The Events methods, in the three ways an app can receive events:
//
//   events/poll                           the app asks for what is new
//   events/stream                         the server writes to an open request
//   events/subscribe, events/unsubscribe  the server calls the app's web address
//
// All of them are for the company of the verified sign-in. No method takes a
// company or a user.
import { ProtocolError, type McpServer, type ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { UserState } from "../state/user-state";
import { MAX_SUBSCRIPTIONS, type Allowance } from "../state/user-state";
import type { Tenant } from "../tenant";
import { READ, WRITE } from "../auth/scope-names";
import { hasScope } from "../auth/scopes";
import { tenantEnvelope, tenantKey } from "../tenancy/names";
import type { InventoryDatabase } from "../tools/database";
import { CURSOR, eventsAfter, latestCursor, type StoredEvent } from "./outbox";
import { deliveryMessage, type EventMessage } from "./publish";
import { EVENT_NAMES, eventDescriptors, EVENTS_EXTENSION, noArguments, type EventName } from "./types";
import { badUrl, secretKey, verifyEndpoint } from "./webhook";

const INVALID = -32602;
export const NOT_FOUND = -32023;
export const FORBIDDEN = -32024;
export const TOO_MANY = -32025;
export const CALLBACK_FAILED = -32027;

export const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const POLL_AGAIN_MS = 30_000;
const REPLAY = 50;

/**
 * An open stream looks for new events this often and closes after `life`, to
 * stay within what one request may do. The app then reconnects with its cursor.
 * Tests shorten both.
 */
export const streamTiming = { everyMs: 5000, lifeMs: 55_000 };

const cursor = z.string().max(20).nullish();
const named = { name: z.string().max(100), arguments: z.record(z.string(), z.unknown()).default({}) };
const age = z.number().int().min(0).optional();

const pollParams = z.looseObject({ ...named, cursor, maxAgeMs: age, maxEvents: z.number().int().min(1).optional() });
const streamParams = z.looseObject({ ...named, cursor, maxAgeMs: age });
const subscribeParams = z.looseObject({
  ...named,
  cursor,
  ttlMs: z.number().int().min(0).nullish(),
  delivery: z.looseObject({ mode: z.string(), url: z.string().max(2000), secret: z.string().max(200) }),
});
const unsubscribeParams = z.looseObject({ ...named, delivery: z.looseObject({ url: z.string().max(2000) }) });

function checkEvent(params: { name: string; arguments: Record<string, unknown> }): EventName {
  if (!(EVENT_NAMES as readonly string[]).includes(params.name)) {
    throw new ProtocolError(NOT_FOUND, "No such event", { kind: "event" });
  }
  if (!noArguments.safeParse(params.arguments).success) {
    throw new ProtocolError(INVALID, "This event takes no arguments");
  }
  return params.name as EventName;
}

/** The same two scopes as the tools: reading events needs inventory:read, subscribing needs inventory:write. */
function needScope(ctx: ServerContext, scope: typeof READ | typeof WRITE): void {
  if (!hasScope(ctx.http?.authInfo?.scopes, scope)) {
    throw new ProtocolError(FORBIDDEN, `This connection was not given the ${scope} scope`, { scope });
  }
}

function checkCursor(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  if (!CURSOR.test(value)) throw new ProtocolError(INVALID, "That cursor isn't one of ours");
  return value;
}

/** The same user, address and event always give the same id. */
async function subscriptionId(tenant: Tenant, url: string, name: string): Promise<string> {
  const key = JSON.stringify([tenant.orgId, tenant.userId, url, name, {}]);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)));
  return `sub_${btoa(String.fromCharCode(...hash.slice(0, 18))).replaceAll("+", "-").replaceAll("/", "_")}`;
}

export interface EventServices {
  database: InventoryDatabase;
  state: DurableObjectStub<UserState>;
  queue: Queue<EventMessage>;
  allowWrite: () => Promise<Allowance>;
  /** Reads the caller's membership again, for a stream that stays open. */
  stillMember: () => Promise<boolean>;
}

export function registerEvents(server: McpServer, services: EventServices, tenant: Tenant): void {
  const { database, state, queue } = services;
  const { orgId } = tenant;

  // The final specification names the extension. ChatGPT follows an earlier
  // draft that reads a plain "events" capability. Both mean the methods below.
  server.server.registerCapabilities({
    events: {},
    extensions: { [EVENTS_EXTENSION]: {} },
  } as Parameters<typeof server.server.registerCapabilities>[0]);

  // A database or network failure is reported without its details.
  async function safely<Result>(action: string, run: () => Promise<Result>): Promise<Result> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof ProtocolError) throw error;
      const { code, name } = error as { code?: string; name?: string };
      console.error(`${tenantKey(tenant, "error")} Could not ${action}: ${code ?? name ?? "unknown error"}`);
      throw new ProtocolError(-32603, `Could not ${action} just now. Try again shortly.`);
    }
  }

  const limit = async () => {
    const allowance = await services.allowWrite();
    if (!allowance.allowed) {
      throw new ProtocolError(TOO_MANY, `Too many changes. Wait ${allowance.retryAfterSeconds} seconds.`, {
        limit: "writes_per_minute",
      });
    }
  };

  server.server.setRequestHandler("events/list", { params: z.looseObject({}) }, async (_params, ctx: ServerContext) => {
    needScope(ctx, READ);
    return { events: eventDescriptors };
  });

  server.server.setRequestHandler("events/poll", { params: pollParams }, async (params, ctx: ServerContext) => {
    needScope(ctx, READ);
    const name = checkEvent(params);
    const after = checkCursor(params.cursor);
    return safely("read the events", () =>
      database(async (query) => {
        const nextPollMs = POLL_AGAIN_MS;
        // No cursor means from now on.
        if (after === null) {
          return { events: [], cursor: await latestCursor(query, orgId), hasMore: false, truncated: false, nextPollMs };
        }
        const page = await eventsAfter(query, orgId, {
          name,
          cursor: after,
          limit: Math.min(params.maxEvents ?? REPLAY, REPLAY),
          maxAgeMs: params.maxAgeMs,
        });
        // The cursor is the reply's, not each event's.
        return { ...page, events: page.events.map(({ cursor: _, ...event }) => event), nextPollMs };
      }),
    );
  });

  server.server.setRequestHandler("events/stream", { params: streamParams }, async (params, ctx: ServerContext) => {
    needScope(ctx, READ);
    const name = checkEvent(params);
    const asked = checkCursor(params.cursor);
    const marked = { "io.modelcontextprotocol/subscriptionId": ctx.mcpReq.id };
    const tell = (method: string, body: Record<string, unknown>) =>
      ctx.mcpReq.notify({ method, params: { ...body, _meta: marked } });
    const signal = ctx.mcpReq.signal;
    const ends = Date.now() + streamTiming.lifeMs;

    return safely("stream the events", async () => {
      let at = asked ?? (await database((query) => latestCursor(query, orgId)));
      let truncated = false;
      let first = true;
      while (!signal.aborted) {
        // Membership was checked when the request arrived. It may have ended since.
        if (!first && !(await services.stillMember())) {
          await tell("notifications/events/terminated", {
            error: { code: FORBIDDEN, message: "You are no longer a member of this company." },
          });
          break;
        }
        const page = await database((query) =>
          eventsAfter(query, orgId, { name, cursor: at, limit: REPLAY, maxAgeMs: first ? params.maxAgeMs : undefined }),
        );
        if (first) {
          truncated = page.truncated;
          await tell("notifications/events/active", { cursor: at, truncated, heartbeatMs: streamTiming.everyMs });
        }
        for (const event of page.events) await tell("notifications/events/event", { ...event });
        at = page.cursor;
        first = false;
        if (page.hasMore) continue;
        await tell("notifications/events/heartbeat", { cursor: at });
        if (Date.now() + streamTiming.everyMs > ends) break;
        await new Promise((resolve) => setTimeout(resolve, streamTiming.everyMs));
      }
      return {};
    });
  });

  server.server.setRequestHandler("events/subscribe", { params: subscribeParams }, async (params, ctx: ServerContext) => {
    needScope(ctx, WRITE);
    const name = checkEvent(params);
    const asked = checkCursor(params.cursor);
    const { mode, url, secret } = params.delivery;
    if (mode !== "webhook") throw new ProtocolError(INVALID, 'delivery.mode must be "webhook"');
    const problem = badUrl(url);
    if (problem) throw new ProtocolError(INVALID, `That delivery address can't be used. ${problem}`);
    if (!secretKey(secret)) throw new ProtocolError(INVALID, "delivery.secret must be whsec_ and 24 to 64 bytes in base64");

    return safely("subscribe", async () => {
      await limit();
      const id = await subscriptionId(tenant, url, name);
      const target = { url, secret, subscriptionId: id };
      const existing = await state.getSubscription(id);
      if (!existing && (await state.subscriptions()).length >= MAX_SUBSCRIPTIONS) {
        throw new ProtocolError(TOO_MANY, "Too many subscriptions. Remove one first.", {
          limit: "subscriptions",
          max: MAX_SUBSCRIPTIONS,
        });
      }
      if (!(await state.isVerified(url))) {
        const reason = await verifyEndpoint(target);
        if (reason) throw new ProtocolError(CALLBACK_FAILED, "The delivery address failed verification", { reason });
        await state.markVerified(url);
      }
      // A new subscription with an old cursor wants what it missed.
      const { now, missed } = await database(async (query) => {
        const now = await latestCursor(query, orgId);
        if (existing || asked === null) return { now, missed: null };
        return { now, missed: await eventsAfter(query, orgId, { name, cursor: asked, limit: REPLAY }) };
      });
      // Always finite, a day at most, so a forgotten subscription ends by itself.
      const life = Math.min(Math.max(params.ttlMs ?? DAY_MS, MINUTE_MS), DAY_MS);
      const expiresAt = Date.now() + life;
      const saved = await state.saveSubscription({ id, name, url, secret, since: asked ?? now, expiresAt });
      if (saved === "too_many") throw new ProtocolError(TOO_MANY, "Too many subscriptions. Remove one first.");
      const envelope = tenantEnvelope(tenant);
      const replay: StoredEvent[] = missed?.events ?? [];
      for (const event of replay) await queue.send(deliveryMessage(envelope, id, event.eventId));
      return {
        id,
        refreshBefore: new Date(expiresAt).toISOString(),
        // Safe to save: nothing after it has been given up on.
        cursor: asked ?? now,
        truncated: missed?.hasMore ?? false,
      };
    });
  });

  server.server.setRequestHandler("events/unsubscribe", { params: unsubscribeParams }, async (params, ctx: ServerContext) => {
    needScope(ctx, WRITE);
    const name = checkEvent(params);
    return safely("unsubscribe", async () => {
      await limit();
      // Found by what it is made of, among this user's own. Removing one that
      // doesn't exist is fine.
      await state.removeSubscription(await subscriptionId(tenant, params.delivery.url, name));
      return {};
    });
  });
}
