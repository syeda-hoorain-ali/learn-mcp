// Risks 1 and 2 in SECURITY.md: a destructive tool must not run on one call.
// remove_member is used to test every refusal, because it touches only the
// sign-in database. The other tools share the same helper, and the last tests
// show each of them asks first.
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rpc } from "../client";
import { calls, useFakeDatabase } from "../fake-database";
import { addMember, connect, signUp, type User } from "../oauth";

beforeEach(() => useFakeDatabase());
afterEach(() => vi.useRealTimers());

const FORMS = { elicitation: { form: {} } };
const accept = (typed: string) => ({ confirm: { action: "accept", content: { typed } } });

interface Admin {
  user: User;
  token: string;
  orgId: string;
}
async function admin(name: string): Promise<Admin> {
  const user = await signUp(name);
  const { token, claims } = await connect(user);
  return { user, token, orgId: String(claims.org_id) };
}

/** A company with an admin and a member, and the member's address. */
async function company() {
  const boss = await admin("boss");
  const worker = await signUp("worker");
  await addMember(worker.userId, boss.orgId, "member");
  return { boss, worker };
}

const isMember = async (userId: string, orgId: string) =>
  Boolean(await env.AUTH_DB.prepare('SELECT 1 AS yes FROM "member" WHERE "userId" = ? AND "organizationId" = ?').bind(userId, orgId).first());

const call = (token: string, args: Record<string, unknown>, extra: Record<string, unknown> = {}, caps?: Record<string, unknown>) =>
  rpc("tools/call", { name: "remove_member", arguments: args, ...extra }, token, caps);

describe("a confirmation from an app that can show forms", () => {
  it("asks first, and removes nobody until the person types the address", async () => {
    const { boss, worker } = await company();
    const first = await call(boss.token, { email: worker.email }, {}, FORMS);

    expect(first.result.resultType).toBe("input_required");
    expect(first.result.inputRequests.confirm.params.message).toContain(worker.email);
    expect(first.result.requestState).toMatch(/^v1\./);
    expect(await isMember(worker.userId, boss.orgId)).toBe(true);

    const second = await call(boss.token, { email: worker.email }, { inputResponses: accept(worker.email), requestState: first.result.requestState }, FORMS);
    expect(second.result.content[0].text).toContain("Removed");
    expect(await isMember(worker.userId, boss.orgId)).toBe(false);
  });

  it("does nothing when the person declines", async () => {
    const { boss, worker } = await company();
    const { result } = await call(boss.token, { email: worker.email }, {}, FORMS);
    const declined = await call(
      boss.token,
      { email: worker.email },
      { inputResponses: { confirm: { action: "decline" } }, requestState: result.requestState },
      FORMS,
    );
    expect(declined.result.isError).toBe(true);
    expect(await isMember(worker.userId, boss.orgId)).toBe(true);
  });

  it("does nothing when they type something else", async () => {
    const { boss, worker } = await company();
    const { result } = await call(boss.token, { email: worker.email }, {}, FORMS);
    const wrong = await call(boss.token, { email: worker.email }, { inputResponses: accept("yes"), requestState: result.requestState }, FORMS);
    expect(wrong.result.isError).toBe(true);
    expect(await isMember(worker.userId, boss.orgId)).toBe(true);
  });

  it("refuses a confirmation reused for different arguments", async () => {
    const { boss, worker } = await company();
    const other = await signUp("other");
    await addMember(other.userId, boss.orgId, "member");
    const { result } = await call(boss.token, { email: worker.email }, {}, FORMS);

    // The person agreed to remove the worker. The caller swaps in someone else.
    const swapped = await call(boss.token, { email: other.email }, { inputResponses: accept(other.email), requestState: result.requestState }, FORMS);
    expect(swapped.result.isError).toBe(true);
    expect(swapped.result.content[0].text).toContain("different request");
    expect(await isMember(other.userId, boss.orgId)).toBe(true);
    expect(await isMember(worker.userId, boss.orgId)).toBe(true);
  });

  it("refuses a state for another tool", async () => {
    const { boss, worker } = await company();
    const { result } = await call(boss.token, { email: worker.email }, {}, FORMS);
    const other = await rpc(
      "tools/call",
      { name: "clear_draft", arguments: {}, inputResponses: accept("clear"), requestState: result.requestState },
      boss.token,
      FORMS,
    );
    // The seal is valid here (same person, same method), so the tool check catches it.
    expect(other.result.isError).toBe(true);
    expect(await isMember(worker.userId, boss.orgId)).toBe(true);
  });

  it("refuses a state that was changed, or that is not one of ours", async () => {
    const { boss, worker } = await company();
    const { result } = await call(boss.token, { email: worker.email }, {}, FORMS);
    const [head, body, mac] = result.requestState.split(".");
    for (const bad of [`${head}.${body}.${mac!.slice(0, -2)}AA`, `${head}.${body!.slice(0, -2)}AA.${mac}`, "v1.garbage.garbage", "anything"]) {
      const reply = await call(boss.token, { email: worker.email }, { inputResponses: accept(worker.email), requestState: bad }, FORMS);
      expect(reply.error?.code).toBe(-32602);
    }
    expect(await isMember(worker.userId, boss.orgId)).toBe(true);
  });

  it("refuses a state that has expired", async () => {
    const { boss, worker } = await company();
    const { result } = await call(boss.token, { email: worker.email }, {}, FORMS);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 20 * 60 * 1000 });
    const late = await call(boss.token, { email: worker.email }, { inputResponses: accept(worker.email), requestState: result.requestState }, FORMS);
    expect(late.error?.code).toBe(-32602);
    expect(await isMember(worker.userId, boss.orgId)).toBe(true);
  });

  it("refuses a state replayed by another admin of the same company", async () => {
    const { boss, worker } = await company();
    const second = await signUp("second-admin");
    await addMember(second.userId, boss.orgId, "admin");
    const theirs = (await connect(second, boss.orgId)).token;

    const { result } = await call(boss.token, { email: worker.email }, {}, FORMS);
    const replay = await call(theirs, { email: worker.email }, { inputResponses: accept(worker.email), requestState: result.requestState }, FORMS);
    expect(replay.error?.code).toBe(-32602);
    expect(await isMember(worker.userId, boss.orgId)).toBe(true);
  });

  it("refuses a state replayed by an admin of another company", async () => {
    const { boss, worker } = await company();
    const stranger = await admin("stranger");
    const { result } = await call(boss.token, { email: worker.email }, {}, FORMS);
    const replay = await call(stranger.token, { email: worker.email }, { inputResponses: accept(worker.email), requestState: result.requestState }, FORMS);
    expect(replay.error?.code).toBe(-32602);
    expect(await isMember(worker.userId, boss.orgId)).toBe(true);
  });

  it("is refused for a member before it asks anything", async () => {
    const { boss, worker } = await company();
    const workerToken = (await connect(worker, boss.orgId)).token;
    const reply = await call(workerToken, { email: boss.user.email }, {}, FORMS);
    expect(reply.result.isError).toBe(true);
    expect(reply.result.content[0].text).toContain("403 Forbidden");
    expect(reply.result.requestState).toBeUndefined();
  });
});

describe("the two-call fallback for an app without forms", () => {
  const token = (text: string) => /confirmation_token "([^"]+)"/.exec(text)![1]!;

  it("asks first, then removes only with the token and what the person typed", async () => {
    const { boss, worker } = await company();
    const first = await call(boss.token, { email: worker.email });
    expect(first.result.isError).toBe(true);
    expect(first.result.content[0].text).toContain("Nothing has been done yet");
    expect(await isMember(worker.userId, boss.orgId)).toBe(true);

    const sealed = token(first.result.content[0].text);
    const without = await call(boss.token, { email: worker.email, confirmation_token: sealed });
    expect(without.result.isError).toBe(true);
    expect(await isMember(worker.userId, boss.orgId)).toBe(true);

    const done = await call(boss.token, { email: worker.email, confirmation_token: sealed, typed_confirmation: worker.email });
    expect(done.result.content[0].text).toContain("Removed");
    expect(await isMember(worker.userId, boss.orgId)).toBe(false);
  });

  it("refuses a made-up, changed or swapped token", async () => {
    const { boss, worker } = await company();
    const other = await signUp("other");
    await addMember(other.userId, boss.orgId, "member");
    const first = await call(boss.token, { email: worker.email });
    const sealed = token(first.result.content[0].text);
    const attempts = [
      { email: worker.email, confirmation_token: "made-up", typed_confirmation: worker.email },
      { email: worker.email, confirmation_token: sealed.slice(0, -2) + "AA", typed_confirmation: worker.email },
      // A token for the worker, used to remove someone else.
      { email: other.email, confirmation_token: sealed, typed_confirmation: other.email },
    ];
    for (const args of attempts) {
      expect((await call(boss.token, args)).result.isError).toBe(true);
    }
    expect(await isMember(worker.userId, boss.orgId)).toBe(true);
    expect(await isMember(other.userId, boss.orgId)).toBe(true);
  });

  it("refuses a token minted for another person, in the same or another company", async () => {
    const { boss, worker } = await company();
    const second = await signUp("second-admin");
    await addMember(second.userId, boss.orgId, "admin");
    const theirs = (await connect(second, boss.orgId)).token;
    const stranger = await admin("stranger");

    const sealed = token((await call(boss.token, { email: worker.email })).result.content[0].text);
    for (const who of [theirs, stranger.token]) {
      const reply = await call(who, { email: worker.email, confirmation_token: sealed, typed_confirmation: worker.email });
      expect(reply.result.isError).toBe(true);
    }
    expect(await isMember(worker.userId, boss.orgId)).toBe(true);
  });
});

describe("every other tool that changes the company asks first", () => {
  it("clear_draft, update_company_playbook, add_terms_document, bulk_import_stock, update_company_settings and invite_member change nothing on a first call", async () => {
    const boss = await admin("asker");
    const csv = "sku,counted_quantity\nA4-REAM,5";
    const first: [string, Record<string, unknown>][] = [
      ["clear_draft", {}],
      ["update_company_playbook", { weekly_reorder_budget: 100000 }],
      ["add_terms_document", { document: "returns", title: "Returns", text: "1. Returns within 14 days." }],
      ["bulk_import_stock", { csv }],
      ["record_stock_movement", { sku: "A4-REAM", quantity: 1, reason: "adjustment" }],
      ["update_company_settings", { currency: "USD" }],
      ["invite_member", { email: "new-person@example.com" }],
    ];
    const before = calls.length;
    for (const [name, args] of first) {
      for (const caps of [FORMS, undefined]) {
        const reply = await rpc("tools/call", { name, arguments: args }, boss.token, caps);
        const asked = reply.result?.resultType === "input_required" || reply.result?.content?.[0]?.text?.includes("Nothing has been done yet");
        expect(asked, `${name} must ask first (${caps ? "forms" : "no forms"}): ${JSON.stringify(reply).slice(0, 300)}`).toBe(true);
      }
    }
    // Asking reads and writes no business data.
    expect(calls.slice(before).filter((c) => /insert|update|delete/i.test(c.sql))).toEqual([]);
  });
});

describe("a confirmation works once", () => {
  const token = (text: string) => /confirmation_token "([^"]+)"/.exec(text)![1]!;

  it("refuses the same answer played again, after the member was added back (form)", async () => {
    const { boss, worker } = await company();
    const first = await call(boss.token, { email: worker.email }, {}, FORMS);
    const answer = { inputResponses: accept(worker.email), requestState: first.result.requestState };
    expect((await call(boss.token, { email: worker.email }, answer, FORMS)).result.content[0].text).toContain("Removed");

    await addMember(worker.userId, boss.orgId, "member");
    const replay = await call(boss.token, { email: worker.email }, answer, FORMS);
    expect(replay.result.isError).toBe(true);
    expect(replay.result.content[0].text).toContain("already used");
    expect(await isMember(worker.userId, boss.orgId)).toBe(true);
  });

  it("refuses the same token played again, so a model can't reuse it (fallback)", async () => {
    const { boss, worker } = await company();
    const sealed = token((await call(boss.token, { email: worker.email })).result.content[0].text);
    const args = { email: worker.email, confirmation_token: sealed, typed_confirmation: worker.email };
    expect((await call(boss.token, args)).result.content[0].text).toContain("Removed");

    await addMember(worker.userId, boss.orgId, "member");
    const replay = await call(boss.token, args);
    expect(replay.result.isError).toBe(true);
    expect(replay.result.content[0].text).toContain("already used");
    expect(await isMember(worker.userId, boss.orgId)).toBe(true);
  });

  it("doesn't spend a confirmation on a wrong word, so the person can type it again", async () => {
    const { boss, worker } = await company();
    const first = await call(boss.token, { email: worker.email }, {}, FORMS);
    const state = first.result.requestState;
    const wrong = await call(boss.token, { email: worker.email }, { inputResponses: accept("nope"), requestState: state }, FORMS);
    expect(wrong.result.isError).toBe(true);
    const right = await call(boss.token, { email: worker.email }, { inputResponses: accept(worker.email), requestState: state }, FORMS);
    expect(right.result.content[0].text).toContain("Removed");
  });
});
