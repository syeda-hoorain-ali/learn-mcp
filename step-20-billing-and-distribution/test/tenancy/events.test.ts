// Events through the real server and real Postgres: the outbox, the tool, poll,
// stream and webhook. The queue and the subscriber's web address are stood in
// for, so each test decides when a message is delivered and what answers it.
import { createExecutionContext, createMessageBatch, getQueueResult, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eventsAfter } from "../../src/events/outbox";
import { SAFETY_DELAY_SECONDS, type EventMessage } from "../../src/events/publish";
import { CALLBACK_FAILED, NOT_FOUND, streamTiming, TOO_MANY } from "../../src/events/register";
import { badUrl, isPublicAddress, outbound } from "../../src/events/webhook";
import worker from "../../src/index";
import { createOrder } from "../../src/sales/orders";
import { MAX_SUBSCRIPTIONS } from "../../src/state/user-state";
import { tenantObjectName } from "../../src/tenancy/names";
import { databaseFor, directory } from "../../src/tenancy/router";
import { callConfirmed, callTool, rpc, send } from "../client";
import { addMember, call, connect, RESOURCE, signUp, type User } from "../oauth";
import { asOwner, createWorld, secretsOf, type Company } from "./world";

const QUEUE = "learn-mcp-step-20-dev-event-delivery";
const SECRET = `whsec_${btoa("k".repeat(32))}`;

let alpha: Company;
let beta: Company;
let corp: Company;
const product: Record<string, string> = {};

const queued: { body: EventMessage; delaySeconds?: number }[] = [];
interface Hit {
  url: string;
  headers: Record<string, string>;
  body: string;
  redirect?: string;
}
const hits: Hit[] = [];
/** What the subscriber's address answers to an event. */
let answer: () => Response = () => new Response(null, { status: 204 });
let echo = true;

beforeAll(async () => {
  ({ alpha, beta, corp } = await createWorld());
  vi.mocked(env.EVENT_QUEUE.send).mockImplementation(async (body, options) => {
    queued.push({ body: structuredClone(body) as EventMessage, delaySeconds: options?.delaySeconds });
    return undefined as never;
  });
  vi.spyOn(outbound, "resolve").mockImplementation(async (host) =>
    host.startsWith("inside.") ? ["93.184.216.34", "10.0.0.7"] : ["93.184.216.34"],
  );
  vi.spyOn(outbound, "fetch").mockImplementation(async (url, init) => {
    const body = String(init.body);
    hits.push({ url, headers: init.headers as Record<string, string>, body, redirect: init.redirect });
    const content = JSON.parse(body);
    if (content.type === "verification") return Response.json({ challenge: echo ? content.challenge : "wrong" });
    return answer();
  });
  for (const c of [alpha, beta, corp]) {
    const form = await callTool("open_order_form", {}, c.token);
    product[c.name] = form.structuredContent.products[0].name;
  }
}, 120_000);
afterAll(() => void vi.mocked(env.EVENT_QUEUE.send).mockResolvedValue(undefined as never));
beforeEach(() => {
  queued.length = 0;
  hits.length = 0;
  answer = () => new Response(null, { status: 204 });
  echo = true;
});

/** A colleague with their own connection, and their own limit on changes. */
async function colleague(c: Company, role: "admin" | "member" = "admin"): Promise<{ user: User; token: string }> {
  const user = await signUp("watcher");
  await addMember(user.userId, c.orgId, role);
  const { token } = await connect(user, c.orgId);
  return { user, token };
}

const remove = (user: User, c: Company) =>
  env.AUTH_DB.prepare('DELETE FROM "member" WHERE "userId" = ? AND "organizationId" = ?').bind(user.userId, c.orgId).run();

async function order(c: Company, token: string, quantity = 1) {
  const result = await callConfirmed(
    "create_order",
    { customer: `${c.name} Secret Buyer`, items: [{ product: product[c.name], quantity }] },
    token,
  );
  expect(result.isError, result.content[0]?.text).toBeFalsy();
  return result.structuredContent as { order_ref: string; total: number };
}

let sequence = 0;
async function deliver(bodies: unknown[]) {
  const batch = createMessageBatch(
    QUEUE,
    bodies.map((body) => ({ id: `e${++sequence}`, timestamp: new Date(), attempts: 1, body })),
  );
  const ctx = createExecutionContext();
  await worker.queue!(batch, env);
  return getQueueResult(batch, ctx);
}

/** Delivers everything queued, and what that queues, once. Returns the deliveries. */
async function drain(): Promise<EventMessage[]> {
  const deliveries: EventMessage[] = [];
  while (queued.length) {
    const { body } = queued.shift()!;
    if (body.kind === "deliver") deliveries.push(body);
    await deliver([body]);
  }
  return deliveries;
}

const poll = async (token: string, name = "order.created", cursor: string | null = "0") =>
  (await rpc("events/poll", { name, arguments: {}, cursor }, token)).result;

const subscribe = (token: string, url: string, extra: Record<string, unknown> = {}, name = "order.created") =>
  rpc(
    "events/subscribe",
    { name, arguments: {}, cursor: null, delivery: { mode: "webhook", url, secret: SECRET }, ...extra },
    token,
  );

const eventsTo = (url: string) => hits.filter((h) => h.url === url && !JSON.parse(h.body).type);

async function rows(c: Company) {
  const db = asOwner(c.database);
  await db.exec("BEGIN");
  await db.rows("SELECT set_config('app.tenant_id', $1, true)", [c.orgId]);
  const found = await db.rows(
    "SELECT name, data, published_at FROM events WHERE org_id = $1 ORDER BY seq",
    [c.orgId],
  );
  await db.exec("COMMIT");
  return found;
}

describe("what the server says it can do", { timeout: 60_000 }, () => {
  it("announces events in the final and the draft form, and lists two", async () => {
    const { result } = await rpc("server/discover", {}, alpha.token);
    expect(result.capabilities.events).toEqual({});
    expect(result.capabilities.extensions).toMatchObject({ "io.modelcontextprotocol/events": {} });
    expect(result.capabilities.extensions["io.modelcontextprotocol/tasks"]).toBeDefined();
    const list = (await rpc("events/list", {}, alpha.token)).result;
    expect(list.events.map((e: { name: string }) => e.name)).toEqual(["order.created", "sales.threshold_reached"]);
    for (const event of list.events) {
      expect(event.delivery).toEqual(["poll", "push", "webhook"]);
      expect(event.inputSchema.additionalProperties).toBe(false);
    }
  });

  it("answers an app that starts with initialize, as ChatGPT may", async () => {
    const response = await call(RESOURCE, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${alpha.token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "old", version: "1" } },
      }),
    });
    expect(await response.text()).toContain('"events":{}');
  });

  it("refuses an unknown event and arguments", async () => {
    expect((await rpc("events/poll", { name: "salary.changed", cursor: null }, alpha.token)).error?.code).toBe(NOT_FOUND);
    const other = await rpc("events/poll", { name: "order.created", arguments: { org_id: beta.orgId }, cursor: null }, alpha.token);
    expect(other.error?.code).toBe(-32602);
  });
});

describe("the outbox", { timeout: 60_000 }, () => {
  it("gets an event with each saved order, with no personal details beyond the customer's name", async () => {
    const saved = await order(alpha, alpha.token, 2);
    const last = (await rows(alpha)).at(-1)!;
    expect(last.name).toBe("order.created");
    const data = typeof last.data === "string" ? JSON.parse(last.data) : last.data;
    expect(data).toEqual({
      order_ref: saved.order_ref,
      order_date: new Date().toISOString().slice(0, 10),
      customer_name: "Alpha Secret Buyer",
      total: saved.total,
      currency: "PKR",
    });
    expect(JSON.stringify(data)).not.toContain("@secret");
  });

  it("gets nothing from an order that is rolled back", async () => {
    const before = (await rows(alpha)).length;
    const tenant = { orgId: alpha.orgId, ...(await directory.placementOf(env, alpha.orgId)) };
    await expect(
      databaseFor(env, tenant)(async (query) => {
        const result = await createOrder(query, alpha.orgId, alpha.owner.userId, {
          customer: "Alpha Secret Buyer",
          items: [{ product: product.Alpha!, quantity: 1 }],
        });
        expect("order" in result).toBe(true);
        throw new Error("the commit never happens");
      }),
    ).rejects.toThrow("never happens");
    expect((await rows(alpha)).length).toBe(before);
  });

  it("gets one event for one draft, however often it is submitted", async () => {
    const { token } = await colleague(alpha);
    const before = (await rows(alpha)).length;
    await callTool("add_to_draft", { customer: "Alpha Secret Buyer", items: [{ product: product.Alpha!, quantity: 1 }] }, token);
    await callTool("submit_draft", {}, token);
    await callTool("submit_draft", {}, token);
    expect((await rows(alpha)).length).toBe(before + 1);
  });

  it("is published even if sending right after the save fails", async () => {
    const { token } = await colleague(alpha);
    await subscribe(token, "https://safety.example.com/hook");
    queued.length = 0;
    const send = vi.mocked(env.EVENT_QUEUE.send);
    const keep = send.getMockImplementation()!;
    // The safety message goes in; the one after the save is lost.
    send.mockImplementationOnce(keep).mockImplementationOnce(async () => Promise.reject(new Error("queue down")));
    await order(alpha, token);
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ delaySeconds: SAFETY_DELAY_SECONDS, body: { kind: "publish", orgId: alpha.orgId } });
    expect(eventsTo("https://safety.example.com/hook")).toHaveLength(0);
    await drain();
    expect(eventsTo("https://safety.example.com/hook").length).toBeGreaterThan(0);
    expect((await rows(alpha)).every((row) => row.published_at !== null)).toBe(true);
  });
});

describe("the monthly target", { timeout: 60_000 }, () => {
  const reached = async (c: Company) => (await rows(c)).filter((r) => r.name === "sales.threshold_reached").length;

  it("raises one event when reached, and one more only for a new target", async () => {
    const { token } = await colleague(beta);
    await order(beta, token);
    expect(await reached(beta)).toBe(0);
    await callConfirmed("update_company_settings", { monthly_sales_target: 1 }, token);
    await order(beta, token);
    await order(beta, token);
    expect(await reached(beta)).toBe(1);
    await callConfirmed("update_company_settings", { monthly_sales_target: 2 }, token);
    await order(beta, token);
    expect(await reached(beta)).toBe(2);
    const listed = await callTool("list_recent_events", { event: "sales.threshold_reached" }, token);
    expect(listed.structuredContent.events[0].data).toMatchObject({ threshold: 2, currency: "PKR", month: new Date().toISOString().slice(0, 7) });
  });

  it("can't be set by a member", async () => {
    const { token } = await colleague(beta, "member");
    const result = await callConfirmed("update_company_settings", { monthly_sales_target: 3 }, token);
    expect(result.isError).toBe(true);
  });
});

describe("one company never gets another's events", { timeout: 60_000 }, () => {
  it("by tool or by poll, in the same tables or in its own database", async () => {
    await order(alpha, (await colleague(alpha)).token);
    await order(corp, corp.token);
    for (const [mine, others] of [[alpha, [beta, corp]], [beta, [alpha, corp]], [corp, [alpha, beta]]] as const) {
      const listed = await callTool("list_recent_events", { limit: 50 }, mine.token);
      const polled = await poll(mine.token);
      const seen = JSON.stringify([listed, polled]);
      for (const other of others) expect(seen).not.toMatch(secretsOf(other));
    }
    expect((await poll(corp.token)).events).toHaveLength(1);
  });

  it("by webhook", async () => {
    const mine = await colleague(alpha);
    const theirs = await colleague(beta);
    await subscribe(mine.token, "https://alpha.example.com/hook");
    await subscribe(theirs.token, "https://beta.example.com/hook");
    queued.length = 0;
    await order(alpha, mine.token);
    await drain();
    expect(eventsTo("https://alpha.example.com/hook")).toHaveLength(1);
    expect(eventsTo("https://beta.example.com/hook")).toHaveLength(0);
  });

  it("even from a forged message naming its event", async () => {
    const mine = await colleague(alpha);
    const theirs = await colleague(beta);
    const made = (await subscribe(theirs.token, "https://forged.example.com/hook")).result;
    await order(alpha, mine.token);
    const event = (await callTool("list_recent_events", { limit: 1 }, mine.token)).structuredContent.events[0];
    queued.length = 0;
    hits.length = 0;
    // Beta's subscription with Alpha's event, then Alpha's company with Beta's subscriber.
    const base = { kind: "deliver", requestId: "r1", subscriptionId: made.id, eventId: event.event_id };
    await deliver([{ ...base, orgId: beta.orgId, userId: theirs.user.userId }]);
    await deliver([{ ...base, orgId: alpha.orgId, userId: theirs.user.userId }]);
    expect(hits).toHaveLength(0);
  });
});

describe("a webhook subscription", { timeout: 60_000 }, () => {
  it("proves the address first, then sends signed events, and ignores a second delivery", async () => {
    const { token } = await colleague(alpha);
    const url = "https://one.example.com/hook";
    const made = (await subscribe(token, url)).result;
    expect(made).toMatchObject({ id: expect.stringMatching(/^sub_/), truncated: false });
    expect(Date.parse(made.refreshBefore)).toBeGreaterThan(Date.now());
    expect(hits).toHaveLength(1);
    expect(JSON.parse(hits[0]!.body).type).toBe("verification");
    expect(JSON.stringify(made)).not.toContain(SECRET);

    // The same again refreshes it, without asking for proof twice.
    expect((await subscribe(token, url)).result.id).toBe(made.id);
    expect(hits).toHaveLength(1);

    queued.length = 0;
    hits.length = 0;
    const saved = await order(alpha, token);
    const deliveries = await drain();
    const mine = eventsTo(url);
    expect(mine).toHaveLength(1);
    const [hit] = mine;
    const event = JSON.parse(hit!.body);
    expect(event).toMatchObject({ name: "order.created", data: { order_ref: saved.order_ref } });
    expect(hit!.headers["webhook-id"]).toBe(event.eventId);
    expect(hit!.headers["x-mcp-subscription-id"]).toBe(made.id);
    expect(hit!.redirect).toBe("manual");
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode("k".repeat(32)), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    const signature = Uint8Array.from(atob(hit!.headers["webhook-signature"]!.slice(3)), (c) => c.charCodeAt(0));
    const signed = new TextEncoder().encode(`${event.eventId}.${hit!.headers["webhook-timestamp"]}.${hit!.body}`);
    expect(await crypto.subtle.verify("HMAC", key, signature, signed)).toBe(true);

    // The queue delivers the same message again.
    const again = await deliver(deliveries);
    expect(again.explicitAcks).toHaveLength(deliveries.length);
    expect(eventsTo(url)).toHaveLength(1);
  });

  it("sends what was missed when it starts from an older cursor", async () => {
    const { token } = await colleague(alpha);
    const from = (await poll(token, "order.created", null)).cursor;
    await order(alpha, token);
    queued.length = 0;
    await subscribe(token, "https://late.example.com/hook", { cursor: from });
    await drain();
    expect(eventsTo("https://late.example.com/hook")).toHaveLength(1);
  });

  it("stops when the user is removed from the company", async () => {
    const watcher = await colleague(alpha);
    const url = "https://gone.example.com/hook";
    await subscribe(watcher.token, url);
    queued.length = 0;
    await order(alpha, alpha.token);
    // Published while they were still a member, delivered after.
    const waiting: EventMessage[] = [];
    while (queued.length) {
      const { body } = queued.shift()!;
      if (body.kind === "publish") await deliver([body]);
      else waiting.push(body);
    }
    expect(waiting.some((m) => m.userId === watcher.user.userId)).toBe(true);
    await remove(watcher.user, alpha);
    await deliver(waiting);
    expect(eventsTo(url)).toHaveLength(0);
    const state = env.USER_STATE.getByName(tenantObjectName({ orgId: alpha.orgId, userId: watcher.user.userId }));
    expect(await state.subscriptions()).toHaveLength(0);
  });

  it("tries again after a failure, and ends when the address says it is gone", async () => {
    const watcher = await colleague(alpha);
    const url = "https://flaky.example.com/hook";
    const made = (await subscribe(watcher.token, url)).result;
    queued.length = 0;
    await order(alpha, watcher.token);
    const waiting: EventMessage[] = [];
    while (queued.length) {
      const { body } = queued.shift()!;
      if (body.kind === "publish") await deliver([body]);
      else if (body.userId === watcher.user.userId && body.subscriptionId === made.id) waiting.push(body);
    }
    answer = () => new Response(null, { status: 302, headers: { location: "https://10.0.0.1/" } });
    expect((await deliver(waiting)).retryMessages).toHaveLength(1);
    answer = () => new Response(null, { status: 410 });
    expect((await deliver(waiting)).explicitAcks).toHaveLength(1);
    expect(eventsTo(url)).toHaveLength(2);
    expect(eventsTo("https://10.0.0.1/")).toHaveLength(0);
    const state = env.USER_STATE.getByName(tenantObjectName({ orgId: alpha.orgId, userId: watcher.user.userId }));
    expect(await state.getSubscription(made.id)).toBeNull();
  });

  it("ends on unsubscribe", async () => {
    const { token } = await colleague(alpha);
    const url = "https://bye.example.com/hook";
    await subscribe(token, url);
    expect((await rpc("events/unsubscribe", { name: "order.created", arguments: {}, delivery: { url } }, token)).result).toBeDefined();
    queued.length = 0;
    hits.length = 0;
    await order(alpha, token);
    await drain();
    expect(eventsTo(url)).toHaveLength(0);
  });

  it("is refused for an address that isn't a public https one", async () => {
    const { token } = await colleague(alpha);
    for (const url of [
      "http://plain.example.com/hook",
      "https://localhost/hook",
      "https://127.0.0.1/hook",
      "https://0x7f000001/hook",
      "https://[::1]/hook",
      "https://printer.local/hook",
      "https://user:pass@example.com/hook",
      "https://example.com:8443/hook",
    ]) {
      expect((await subscribe(token, url)).error?.code, url).toBe(-32602);
    }
    // A public name that points inside.
    expect((await subscribe(token, "https://inside.example.com/hook")).error?.code).toBe(CALLBACK_FAILED);
    expect(hits).toHaveLength(0);
  });

  it("is refused when the address doesn't answer the challenge", async () => {
    const { token } = await colleague(alpha);
    echo = false;
    expect((await subscribe(token, "https://silent.example.com/hook")).error?.code).toBe(CALLBACK_FAILED);
    expect((await subscribe(token, "https://short.example.com/hook", { delivery: { mode: "webhook", url: "https://short.example.com/hook", secret: "whsec_abc" } })).error?.code).toBe(-32602);
  });

  it("never gives the signing secret back, or writes it to a log (risk 14 in SECURITY.md)", async () => {
    const { token } = await colleague(alpha);
    const lines: string[] = [];
    const spies = (["log", "error", "warn"] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(" "))),
    );
    try {
      const reply = await subscribe(token, "https://quiet.example.com/hook");
      expect(reply.error).toBeUndefined();
      // Also when the address then fails, which is when servers like to log what they sent.
      echo = false;
      await subscribe(token, "https://broken.example.com/hook");
      const secret = SECRET.slice("whsec_".length);
      for (const text of [JSON.stringify(reply), ...lines]) {
        expect(text).not.toContain(SECRET);
        expect(text).not.toContain(secret);
      }
    } finally {
      for (const spy of spies) spy.mockRestore();
      echo = true;
    }
  });

  it(`is limited to ${MAX_SUBSCRIPTIONS} for each user`, async () => {
    const { token } = await colleague(alpha);
    for (let n = 0; n < MAX_SUBSCRIPTIONS; n++) {
      expect((await subscribe(token, `https://many.example.com/${n}`)).error).toBeUndefined();
    }
    expect((await subscribe(token, "https://many.example.com/extra")).error?.code).toBe(TOO_MANY);
  });

  it("outlives the draft's alarm, and is forgotten once it expires", async () => {
    const { user, token } = await colleague(alpha);
    await callTool("add_to_draft", { customer: "Alpha Secret Buyer" }, token);
    const made = (await subscribe(token, "https://alarm.example.com/hook")).result;
    const state = env.USER_STATE.getByName(tenantObjectName({ orgId: alpha.orgId, userId: user.userId }));
    await runInDurableObject(state, (_object, ctx) => {
      const draft = ctx.storage.kv.get<{ updatedAt: number }>("draft")!;
      ctx.storage.kv.put("draft", { ...draft, updatedAt: 0 });
    });
    await runDurableObjectAlarm(state);
    expect(await state.getSubscription(made.id)).not.toBeNull();
    await runInDurableObject(state, (_object, ctx) => {
      const sub = ctx.storage.kv.get<{ expiresAt: number }>(`sub:${made.id}`)!;
      ctx.storage.kv.put(`sub:${made.id}`, { ...sub, expiresAt: 1 });
    });
    await runDurableObjectAlarm(state);
    expect(await runInDurableObject(state, (_object, ctx) => [...ctx.storage.kv.list()].filter(([k]) => k.startsWith("sub:")).length)).toBe(0);
  });
});

describe("a stream", { timeout: 60_000 }, () => {
  beforeAll(() => Object.assign(streamTiming, { everyMs: 150, lifeMs: 1500 }));
  afterAll(() => Object.assign(streamTiming, { everyMs: 5000, lifeMs: 55_000 }));

  const messages = (text: string) =>
    text.split("\n").filter((line) => line.startsWith("data:")).map((line) => JSON.parse(line.slice(5)));

  it("writes new events as they happen, only its own company's", async () => {
    const { token } = await colleague(alpha);
    const response = await send("events/stream", { name: "order.created", arguments: {}, cursor: null }, token);
    const text = response.text();
    await order(corp, corp.token);
    const saved = await order(alpha, token);
    const got = messages(await text);
    expect(got[0].method).toBe("notifications/events/active");
    const events = got.filter((m) => m.method === "notifications/events/event");
    expect(events.map((m) => m.params.data.order_ref)).toEqual([saved.order_ref]);
    expect(events[0].params._meta["io.modelcontextprotocol/subscriptionId"]).toBe(1);
    expect(JSON.stringify(got)).not.toMatch(secretsOf(corp));
    expect(got.at(-1).result).toBeDefined();
  });

  it("ends when the user is removed while it is open", async () => {
    const watcher = await colleague(alpha);
    const response = await send("events/stream", { name: "order.created", arguments: {}, cursor: null }, watcher.token);
    const text = response.text();
    await remove(watcher.user, alpha);
    await order(alpha, alpha.token);
    const got = messages(await text);
    expect(got.map((m) => m.method)).toContain("notifications/events/terminated");
    expect(got.some((m) => m.method === "notifications/events/event")).toBe(false);
  });
});

describe("the address rules", () => {
  it("accept only public addresses", () => {
    for (const address of ["10.1.2.3", "127.0.0.1", "169.254.169.254", "172.16.0.1", "192.168.1.1", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:10.0.0.1", "2002:0a00:0001::1", "2001:db8::1"]) {
      expect(isPublicAddress(address), address).toBe(false);
    }
    expect(isPublicAddress("93.184.216.34")).toBe(true);
    expect(isPublicAddress("2606:4700::1111")).toBe(true);
    expect(badUrl("https://hooks.example.com/a")).toBeNull();
  });

  it("number each company's events by themselves", async () => {
    const tenant = { orgId: corp.orgId, ...(await directory.placementOf(env, corp.orgId)) };
    const page = await databaseFor(env, tenant)((query) => eventsAfter(query, corp.orgId, { cursor: "0", limit: 1 }));
    expect(page.events[0]!.cursor).toBe("1");
  });
});
