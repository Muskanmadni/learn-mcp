import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { userStateName, WRITE_LIMIT_PER_MINUTE } from "../src/user-state.js";

describe("UserState Durable Object", () => {
  it("names objects from the verified company and user", () => {
    expect(userStateName("org-A", "user-1")).toBe("org:org-A:user:user-1");
    expect(userStateName("org-A", "user-1")).not.toBe(userStateName("org-B", "user-1"));
    expect(userStateName("org-A", "user-1")).not.toBe(userStateName("org-A", "user-2"));
  });

  it("keeps a draft order across calls", async () => {
    const stub = env.USER_STATE.get(
      env.USER_STATE.idFromName(userStateName(`org-${crypto.randomUUID()}`, "draft-user"))
    );
    await stub.addItem("Karachi Foods", "Widget A", 2);
    await stub.addItem("Karachi Foods", "Widget B", 1);
    const draft = await stub.getDraft();
    expect(draft?.customerName).toBe("Karachi Foods");
    expect(draft?.items).toHaveLength(2);
    expect(draft?.items[0]?.quantity).toBe(2);

    const { busy } = await stub.beginSubmit();
    expect(busy).toBe(false);
    await stub.markSubmitted("ORD-TEST-11");
    const submitted = await stub.getDraft();
    expect(submitted?.submittedOrderId).toBe("ORD-TEST-11");
    expect(submitted?.items).toHaveLength(0);
  });

  it("enforces the per-user write limit with truly simultaneous calls", async () => {
    const stub = env.USER_STATE.get(
      env.USER_STATE.idFromName(userStateName(`org-${crypto.randomUUID()}`, "limit-user"))
    );
    const results = await Promise.all(
      Array.from({ length: WRITE_LIMIT_PER_MINUTE + 5 }, () => stub.checkWriteLimit())
    );
    expect(results.filter((result) => result.allowed)).toHaveLength(WRITE_LIMIT_PER_MINUTE);
    expect(results.filter((result) => !result.allowed)).toHaveLength(5);
    expect(results.find((result) => !result.allowed)?.retryAfterMs).toBeGreaterThan(0);
  });
});
