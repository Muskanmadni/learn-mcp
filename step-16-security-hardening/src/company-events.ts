import { DurableObject } from "cloudflare:workers";

/**
 * One object per company for event fan-out. Subscriptions themselves live in
 * each user's UserState object; this object only indexes the subscribed user IDs
 * so a company-wide event such as sales.threshold_reached can find them all.
 */
export class CompanyEvents extends DurableObject {
  async addSubscriber(userId: string): Promise<void> {
    const users = await this.subscribers();
    if (!users.includes(userId)) {
      users.push(userId);
      await this.ctx.storage.put("subscribers", users);
    }
  }

  async removeSubscriber(userId: string): Promise<void> {
    const users = await this.subscribers();
    const next = users.filter((id) => id !== userId);
    if (next.length !== users.length) await this.ctx.storage.put("subscribers", next);
  }

  async subscribers(): Promise<string[]> {
    return (await this.ctx.storage.get<string[]>("subscribers")) ?? [];
  }
}

export function companyEventsStub(env: Env, orgId: string) {
  return env.COMPANY_EVENTS.get(env.COMPANY_EVENTS.idFromName(`org:${orgId}:events`));
}
