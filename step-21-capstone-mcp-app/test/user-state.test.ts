// The Durable Object behind drafts and rate limits, in the real Workers runtime.
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { DRAFT_LIFE_MS, WRITES_PER_MINUTE, type Draft } from "../src/state/user-state";
import { tenantObjectName } from "../src/tenancy/names";
import { callTool, rpc } from "./client";
import { connect, signUp } from "./oauth";

const objectFor = (orgId: string, userId: string) =>
  env.USER_STATE.getByName(tenantObjectName({ orgId, userId }));

const line = { product: "Stapler", quantity: 2, unit_cost: 650 };
const supplier = { name: "A Mart", email: "a@mart.example" };

describe("one object per user in each company", () => {
  it("never shares between two companies with the same user id", async () => {
    const inA = objectFor("orgA", "sara");
    const inB = objectFor("orgB", "sara");
    expect(inA.id.equals(inB.id)).toBe(false);

    await inA.changeDraft({ supplier, items: [line] });
    for (let i = 0; i < WRITES_PER_MINUTE; i++) await inA.allowWrite();

    expect(await inB.getDraft()).toBeNull();
    expect((await inB.allowWrite()).allowed).toBe(true);
    expect((await inA.allowWrite()).allowed).toBe(false);
  });
});

describe("the rate limit", () => {
  it("lets exactly the limit through when calls arrive at the same time", async () => {
    const state = objectFor("orgA", "burst");
    const answers = await Promise.all(Array.from({ length: 50 }, () => state.allowWrite()));

    expect(answers.filter((a) => a.allowed)).toHaveLength(WRITES_PER_MINUTE);
    const refused = answers.find((a) => !a.allowed) as { retryAfterSeconds: number };
    expect(refused.retryAfterSeconds).toBeGreaterThan(0);
    expect(refused.retryAfterSeconds).toBeLessThanOrEqual(60);
  });

  it("allows again once the oldest calls are a minute old", async () => {
    const state = objectFor("orgA", "patient");
    for (let i = 0; i < WRITES_PER_MINUTE; i++) await state.allowWrite();
    await runInDurableObject(state, (_, ctx) => {
      const writes = ctx.storage.kv.get<number[]>("writes")!;
      ctx.storage.kv.put("writes", [writes[0]! - 61_000, ...writes.slice(1)]);
    });

    expect((await state.allowWrite()).allowed).toBe(true);
    expect((await state.allowWrite()).allowed).toBe(false);
  });
});

const age = (state: ReturnType<typeof objectFor>, by: number) =>
  runInDurableObject(state, (_, ctx) => {
    const draft = ctx.storage.kv.get<Draft>("draft")!;
    ctx.storage.kv.put("draft", { ...draft, updatedAt: draft.updatedAt - by });
  });
const stored = (state: ReturnType<typeof objectFor>) =>
  runInDurableObject(state, (_, ctx) => ctx.storage.kv.get<Draft>("draft") ?? null);

describe("the draft", () => {
  it("replaces a product's quantity, and 0 removes it", async () => {
    const state = objectFor("orgA", "editor");
    await state.changeDraft({ supplier, items: [line] });
    await state.changeDraft({ items: [{ ...line, quantity: 5 }] });
    expect((await state.getDraft())!.items).toEqual([{ ...line, quantity: 5 }]);
    await state.changeDraft({ items: [{ ...line, quantity: 0 }] });
    expect(await state.getDraft()).toMatchObject({ supplier, items: [] });
  });

  it("can't change while it is being submitted, and keeps its id", async () => {
    const state = objectFor("orgA", "sender");
    await state.changeDraft({ supplier, items: [line] });
    const locked = (await state.startSubmit())!;
    expect(await state.changeDraft({ items: [{ ...line, quantity: 9 }] })).toHaveProperty("problem");
    expect((await state.startSubmit())!.id).toBe(locked.id);
    await state.unlockDraft(locked.id);
    expect(await state.changeDraft({ items: [] })).toHaveProperty("draft.id", locked.id);
  });

  it("is cleared by the alarm after a day untouched, and not before", async () => {
    const state = objectFor("orgA", "sleeper");
    await state.changeDraft({ supplier, items: [line] });
    await age(state, DRAFT_LIFE_MS - 60_000);
    expect(await runDurableObjectAlarm(state)).toBe(true);
    expect(await stored(state)).not.toBeNull();

    await age(state, 120_000);
    expect(await runDurableObjectAlarm(state)).toBe(true);
    expect(await stored(state)).toBeNull();
    expect(await runDurableObjectAlarm(state)).toBe(false);
  });
});

describe("every write tool", () => {
  const WRITE_CALLS: [string, Record<string, unknown>][] = [
    ["create_purchase_order", { supplier: "A", items: [{ product: "B", quantity: 1 }] }],
    ["save_reorder_form", { supplier: "A", items: [{ product: "B", quantity: 1 }], idempotency_key: "key-12345678" }],
    ["add_to_draft", { supplier: "A" }],
    ["clear_draft", {}],
    ["submit_draft", {}],
    ["bulk_import_stock", { csv: "x" }],
    ["approve_purchase_order", { po_ref: "PO-1003" }],
    ["record_delivery", { po_ref: "PO-1002" }],
    ["approve_from_card", { po_ref: "PO-1003", decision: "approve" }],
    ["receive_from_card", { po_ref: "PO-1002" }],
    ["cancel_purchase_order", { po_ref: "PO-1003" }],
    ["record_stock_movement", { sku: "A4-REAM", quantity: 1, reason: "adjustment" }],
    ["update_company_settings", { currency: "USD" }],
    ["update_company_playbook", { max_open_orders: 1 }],
    ["add_terms_document", { document: "returns", title: "Returns", text: "1. A rule." }],
    ["invite_member", { email: "x@example.com" }],
    ["remove_member", { email: "x@example.com" }],
    ["upgrade_plan", { plan: "pro" }],
    ["manage_subscription", {}],
    ["resume_import", { import_id: "00000000-0000-4000-8000-000000000000" }],
  ];

  it("is refused over the limit, with when to try again, while reading still works", async () => {
    const user = await signUp("limited");
    const { token, claims } = await connect(user);
    const state = objectFor(claims.org_id as string, user.userId);
    for (let i = 0; i < WRITES_PER_MINUTE; i++) await state.allowWrite();

    const { result } = await rpc("tools/list", {}, token);
    const writes = result.tools.filter((t: any) => !t.annotations.readOnlyHint).map((t: any) => t.name);
    expect(writes.sort()).toEqual(WRITE_CALLS.map(([name]) => name).sort());
    for (const [name, args] of WRITE_CALLS) {
      const refused = await callTool(name, args, token);
      expect(refused.isError, name).toBe(true);
      expect(refused.content[0]?.text, name).toMatch(/Rate limit reached.*Wait \d+ seconds/);
    }
    expect((await callTool("view_draft", {}, token)).structuredContent).toEqual({ draft: null });
  });

  it("counts calls through the server", async () => {
    const user = await signUp("counted");
    const { token } = await connect(user);
    const texts: string[] = [];
    for (let i = 0; i <= WRITES_PER_MINUTE; i++) texts.push((await callTool("clear_draft", {}, token)).content[0]!.text);
    expect(texts.filter((t) => t.startsWith("Rate limit"))).toHaveLength(1);
    expect(texts.at(-1)).toMatch(/^Rate limit/);
  });
});
