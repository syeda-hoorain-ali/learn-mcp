// One user's state in one company: a draft order and a count of recent writes.
// Each object has its own storage, and every request for its name reaches it, so
// two calls can never both act on an old count. The methods read and write
// without waiting on anything in between, so no other call can slip in.
// From step 15 it also holds the user's webhook subscriptions to events.
import { DurableObject } from "cloudflare:workers";
import type { EventName } from "../events/types";

export const WRITES_PER_MINUTE = 20;
/** Reads are cheap, so far more. Searches by meaning each spend a Workers AI call. */
export const READS_PER_MINUTE = 120;
export const SEARCHES_PER_MINUTE = 20;
export type ReadKind = "reads" | "searches";
const READ_LIMITS: Record<ReadKind, number> = { reads: READS_PER_MINUTE, searches: SEARCHES_PER_MINUTE };
export const MAX_LINES = 20;
export const DRAFT_LIFE_MS = 24 * 60 * 60 * 1000;
const WINDOW_MS = 60 * 1000;
// A confirmation lives 5 minutes (src/security/confirm.ts). Its id is remembered a little longer.
const CONFIRMATION_LIFE_MS = 6 * 60 * 1000;
const MAX_SPENT = 200;
export const MAX_SUBSCRIPTIONS = 10;
/** How long a proven web address stays proven. */
const VERIFIED_MS = 60 * 60 * 1000;
/** Delivered event ids remembered for each subscription, to drop copies. */
const REMEMBERED = 200;

export interface Subscription {
  id: string;
  name: EventName;
  url: string;
  /** The key the subscriber checks our signature with. Never logged or returned. */
  secret: string;
  /** Only events after this one are wanted. */
  since: string;
  expiresAt: number;
}

export interface DraftLine {
  product: string;
  quantity: number;
  /** The catalog price when the line was added. The order takes the price at submit. */
  unit_price: number;
}

export interface Draft {
  /** Saved with the order, so one draft can't become two orders. */
  id: string;
  customer: { name: string; email: string } | null;
  items: DraftLine[];
  /** True from the start of a submit until we know whether the order was saved. */
  submitting: boolean;
  updatedAt: number;
}

export interface DraftChanges {
  customer?: Draft["customer"];
  /** Each replaces that product's line. A quantity of 0 removes it. */
  items: DraftLine[];
}

export type Allowance = { allowed: true } | { allowed: false; retryAfterSeconds: number };

export class UserState extends DurableObject<Env> {
  /** Counts a write if the user has made fewer than the limit in the last minute. */
  allowWrite(): Allowance {
    return this.count("writes", WRITES_PER_MINUTE);
  }

  /** The same, for calls that only read. Reads and searches are counted apart from writes. */
  allowRead(kind: ReadKind): Allowance {
    return this.count(kind, READ_LIMITS[kind]);
  }

  /**
   * Spends a confirmation's id. True the first time, false every time after, for
   * as long as the confirmation could still be valid.
   */
  spendConfirmation(id: string): boolean {
    const now = Date.now();
    const spent = Object.fromEntries(
      Object.entries(this.ctx.storage.kv.get<Record<string, number>>("spent") ?? {}).filter(([, until]) => until > now),
    );
    if (id in spent) return false;
    // More than a person can confirm in five minutes, so the oldest are safe to drop.
    const kept = Object.entries(spent).sort(([, a], [, b]) => a - b).slice(-MAX_SPENT);
    this.ctx.storage.kv.put("spent", { ...Object.fromEntries(kept), [id]: now + CONFIRMATION_LIFE_MS });
    return true;
  }

  private count(key: string, limit: number): Allowance {
    const now = Date.now();
    const recent = (this.ctx.storage.kv.get<number[]>(key) ?? []).filter((at) => at > now - WINDOW_MS);
    if (recent.length >= limit) {
      // A refused call isn't counted, so waiting always helps.
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((recent[0]! + WINDOW_MS - now) / 1000)) };
    }
    this.ctx.storage.kv.put(key, [...recent, now]);
    return { allowed: true };
  }

  getDraft(): Draft | null {
    const draft = this.ctx.storage.kv.get<Draft>("draft");
    // The alarm removes an old draft. This covers an alarm that runs late.
    return draft && draft.updatedAt > Date.now() - DRAFT_LIFE_MS ? draft : null;
  }

  async changeDraft(changes: DraftChanges): Promise<{ draft: Draft | null } | { problem: string }> {
    const current = this.getDraft();
    if (current?.submitting) {
      return {
        problem:
          "This draft is being submitted, and the order may already be saved. Call submit_draft again to finish it (it can't order twice). Don't change it first.",
      };
    }
    const lines = new Map((current?.items ?? []).map((line) => [line.product, line]));
    for (const line of changes.items) {
      if (line.quantity === 0) lines.delete(line.product);
      else lines.set(line.product, line);
    }
    if (lines.size > MAX_LINES) return { problem: `A draft holds at most ${MAX_LINES} products.` };
    const customer = changes.customer ?? current?.customer ?? null;
    if (!customer && !lines.size) {
      await this.clearDraft();
      return { draft: null };
    }
    const draft: Draft = {
      id: current?.id ?? crypto.randomUUID(),
      customer,
      items: [...lines.values()],
      submitting: false,
      updatedAt: Date.now(),
    };
    await this.save(draft);
    return { draft };
  }

  /** Returns what was thrown away. */
  async clearDraft(): Promise<Draft | null> {
    const draft = this.getDraft();
    this.ctx.storage.kv.delete("draft");
    await this.rearm();
    return draft;
  }

  /** Locks a complete draft, so it can't change while it is being saved. */
  async startSubmit(): Promise<Draft | null> {
    const draft = this.getDraft();
    if (!draft?.customer || !draft.items.length) return draft;
    const locked = { ...draft, submitting: true, updatedAt: Date.now() };
    await this.save(locked);
    return locked;
  }

  /** Nothing was saved, so the draft may change again. */
  async unlockDraft(id: string): Promise<void> {
    const draft = this.getDraft();
    if (draft?.id === id) await this.save({ ...draft, submitting: false });
  }

  /** The order is saved. Only that draft is removed, never a newer one. */
  async finishSubmit(id: string): Promise<void> {
    if (this.getDraft()?.id === id) await this.clearDraft();
  }

  private async save(draft: Draft) {
    this.ctx.storage.kv.put("draft", draft);
    await this.rearm();
  }

  /** The user's subscriptions that haven't expired. */
  subscriptions(): Subscription[] {
    const now = Date.now();
    return [...this.ctx.storage.kv.list<Subscription>({ prefix: "sub:" })]
      .map(([, value]) => value)
      .filter((sub) => sub.expiresAt > now);
  }

  getSubscription(id: string): Subscription | null {
    const sub = this.ctx.storage.kv.get<Subscription>(`sub:${id}`);
    return sub && sub.expiresAt > Date.now() ? sub : null;
  }

  /** Saves a new subscription or refreshes one. A refresh keeps where it started. */
  async saveSubscription(sub: Subscription): Promise<"saved" | "too_many"> {
    const old = this.getSubscription(sub.id);
    if (!old && this.subscriptions().length >= MAX_SUBSCRIPTIONS) return "too_many";
    this.ctx.storage.kv.put(`sub:${sub.id}`, old ? { ...sub, since: old.since } : sub);
    await this.rearm();
    return "saved";
  }

  async removeSubscription(id: string): Promise<void> {
    this.forget(id);
    await this.rearm();
  }

  /** Whether this address proved, lately, that it wants our events. */
  isVerified(url: string): boolean {
    return (this.ctx.storage.kv.get<number>(`verified:${url}`) ?? 0) > Date.now();
  }

  markVerified(url: string): void {
    this.ctx.storage.kv.put(`verified:${url}`, Date.now() + VERIFIED_MS);
  }

  /**
   * Whether this subscription already has this event. For a monthly target, also
   * whether it was already told of that month and target.
   */
  alreadySent(id: string, eventId: string, threshold?: string): boolean {
    if (this.ctx.storage.kv.get<string[]>(`sent:${id}`)?.includes(eventId)) return true;
    return threshold !== undefined && this.ctx.storage.kv.get<string>(`threshold:${id}`) === threshold;
  }

  markSent(id: string, eventId: string, threshold?: string): void {
    // It may have been removed while the message was on its way.
    if (!this.getSubscription(id)) return;
    const sent = this.ctx.storage.kv.get<string[]>(`sent:${id}`) ?? [];
    this.ctx.storage.kv.put(`sent:${id}`, [...sent, eventId].slice(-REMEMBERED));
    if (threshold !== undefined) this.ctx.storage.kv.put(`threshold:${id}`, threshold);
  }

  private forget(id: string) {
    for (const key of [`sub:${id}`, `sent:${id}`, `threshold:${id}`]) this.ctx.storage.kv.delete(key);
  }

  // Wakes the object when the next thing in it expires, even if nobody calls.
  private async rearm() {
    const draft = this.ctx.storage.kv.get<Draft>("draft");
    const ends = [
      ...(draft ? [draft.updatedAt + DRAFT_LIFE_MS] : []),
      ...[...this.ctx.storage.kv.list<Subscription>({ prefix: "sub:" })].map(([, sub]) => sub.expiresAt),
    ];
    if (ends.length) await this.ctx.storage.setAlarm(Math.min(...ends));
    else await this.ctx.storage.deleteAlarm();
  }

  override async alarm(): Promise<void> {
    const now = Date.now();
    const draft = this.ctx.storage.kv.get<Draft>("draft");
    if (draft && draft.updatedAt <= now - DRAFT_LIFE_MS) this.ctx.storage.kv.delete("draft");
    for (const [, sub] of [...this.ctx.storage.kv.list<Subscription>({ prefix: "sub:" })]) {
      if (sub.expiresAt <= now) this.forget(sub.id);
    }
    // A spent confirmation is kept until it would have expired anyway.
    const stillSpent = Object.values(this.ctx.storage.kv.get<Record<string, number>>("spent") ?? {}).some((until) => until > now);
    const keeps = this.ctx.storage.kv.get("draft") || this.subscriptions().length || stillSpent;
    // Nothing left worth keeping: an empty object costs nothing.
    if (!keeps) await this.ctx.storage.deleteAll();
    else await this.rearm();
  }
}
