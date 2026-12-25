import { DurableObject } from "cloudflare:workers";

export interface DraftItem {
  productName: string;
  quantity: number;
}

export interface DraftOrder {
  customerName: string;
  items: DraftItem[];
  updatedAt: number;
  submitting?: boolean;
  submittedOrderId?: string;
}

const DRAFT_KEY = "draft";
const LIMIT_KEY = "write-limit";
export const WRITE_LIMIT_PER_MINUTE = 20;
const DEFAULT_WINDOW_MS = 60_000;
const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * One object per verified company + user, named with the step 7 tenant helper.
 * Holds small, strongly consistent per-user state: a draft order and an exact
 * write rate limit. Business orders still go to Neon.
 */
export class UserState extends DurableObject {
  async getDraft(): Promise<DraftOrder | null> {
    return (await this.ctx.storage.get<DraftOrder>(DRAFT_KEY)) ?? null;
  }

  async addItem(customerName: string, productName: string, quantity: number): Promise<DraftOrder> {
    const current = await this.getDraft();
    const items = current?.items ?? [];
    const existing = items.find((item) => item.productName.toLowerCase() === productName.toLowerCase());
    if (existing) {
      existing.quantity = Math.min(1000, existing.quantity + quantity);
    } else {
      if (items.length >= 50) throw new Error("A draft may hold at most 50 lines.");
      items.push({ productName, quantity });
    }
    const draft: DraftOrder = { customerName, items, updatedAt: Date.now() };
    await this.ctx.storage.put(DRAFT_KEY, draft);
    await this.ctx.storage.setAlarm(Date.now() + DRAFT_TTL_MS);
    return draft;
  }

  async clearDraft(): Promise<void> {
    await this.ctx.storage.delete(DRAFT_KEY);
  }

  /** Idempotent submit: remember the Neon order id, so a retry never duplicates. */
  async beginSubmit(): Promise<{ draft: DraftOrder | null; busy: boolean }> {
    const draft = await this.getDraft();
    if (!draft) return { draft: null, busy: false };
    if (draft.submittedOrderId) return { draft, busy: false };
    if (draft.submitting) return { draft, busy: true };
    await this.ctx.storage.put(DRAFT_KEY, { ...draft, submitting: true });
    return { draft, busy: false };
  }

  async markSubmitted(orderId: string): Promise<void> {
    await this.ctx.storage.put(DRAFT_KEY, {
      customerName: "",
      items: [],
      updatedAt: Date.now(),
      submittedOrderId: orderId,
    });
    await this.ctx.storage.setAlarm(Date.now() + DRAFT_TTL_MS);
  }

  async abortSubmit(): Promise<void> {
    const draft = await this.getDraft();
    if (draft) await this.ctx.storage.put(DRAFT_KEY, { ...draft, submitting: false });
  }

  /** Exact per-user limit: one object handles a user's calls in turn. */
  async checkWriteLimit(
    windowMs = DEFAULT_WINDOW_MS,
    now = Date.now()
  ): Promise<{ allowed: boolean; retryAfterMs: number }> {
    const state = (await this.ctx.storage.get<{ start: number; count: number }>(LIMIT_KEY)) ?? {
      start: now,
      count: 0,
    };
    if (now - state.start >= windowMs) {
      state.start = now;
      state.count = 0;
    }
    if (state.count >= WRITE_LIMIT_PER_MINUTE) {
      return { allowed: false, retryAfterMs: Math.max(1000, windowMs - (now - state.start)) };
    }
    state.count += 1;
    await this.ctx.storage.put(LIMIT_KEY, state);
    return { allowed: true, retryAfterMs: 0 };
  }

  /** Clears a draft left untouched for 24 hours (and old submitted markers). */
  async alarm(): Promise<void> {
    const draft = await this.getDraft();
    if (draft && Date.now() - draft.updatedAt >= DRAFT_TTL_MS) {
      await this.ctx.storage.delete(DRAFT_KEY);
    }
  }
}

export function userStateName(orgId: string, userId: string): string {
  return `org:${orgId}:user:${userId}`;
}

/** Recoverable 429-style error for an exceeded write limit. */
export function rateLimitError(retryAfterMs: number, windowMin = 1) {
  const seconds = Math.ceil(retryAfterMs / 1000);
  return {
    isError: true as const,
    content: [
      {
        type: "text" as const,
        text: `Rate limit reached: at most ${WRITE_LIMIT_PER_MINUTE} write calls per ${windowMin} minute(s). Try again in about ${seconds} second(s); retrying sooner will not work.`,
      },
    ],
  };
}

export async function checkWriteLimit(env: Env, orgId: string, userId: string) {
  const windowMs = Number(env.RATE_LIMIT_WINDOW_MS ?? DEFAULT_WINDOW_MS);
  const id = env.USER_STATE.idFromName(userStateName(orgId, userId));
  const stub = env.USER_STATE.get(id);
  const result = await stub.checkWriteLimit(windowMs);
  return { ...result, windowMin: Math.round(windowMs / 60_000) };
}
