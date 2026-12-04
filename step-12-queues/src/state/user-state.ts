// One user's state in one company: a draft order and a count of recent writes.
// Each object has its own storage, and every request for its name reaches it, so
// two calls can never both act on an old count. The methods read and write
// without waiting on anything in between, so no other call can slip in.
import { DurableObject } from "cloudflare:workers";

export const WRITES_PER_MINUTE = 20;
export const MAX_LINES = 20;
export const DRAFT_LIFE_MS = 24 * 60 * 60 * 1000;
const WINDOW_MS = 60 * 1000;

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
    const now = Date.now();
    const recent = (this.ctx.storage.kv.get<number[]>("writes") ?? []).filter((at) => at > now - WINDOW_MS);
    if (recent.length >= WRITES_PER_MINUTE) {
      // A refused call isn't counted, so waiting always helps.
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((recent[0]! + WINDOW_MS - now) / 1000)) };
    }
    this.ctx.storage.kv.put("writes", [...recent, now]);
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
    await this.ctx.storage.deleteAlarm();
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
    await this.ctx.storage.setAlarm(draft.updatedAt + DRAFT_LIFE_MS);
  }

  // Wakes the object a day after the draft last changed, even if nobody calls.
  override async alarm(): Promise<void> {
    const draft = this.ctx.storage.kv.get<Draft>("draft");
    if (draft && draft.updatedAt > Date.now() - DRAFT_LIFE_MS) {
      await this.ctx.storage.setAlarm(draft.updatedAt + DRAFT_LIFE_MS);
      return;
    }
    // Nothing left worth keeping: an empty object costs nothing.
    await this.ctx.storage.deleteAll();
  }
}
