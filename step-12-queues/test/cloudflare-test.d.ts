declare module "cloudflare:test" {
  /** Bindings and helpers for the Worker under test, provided by @cloudflare/vitest-plugin. */
  export const env: Env;

  export type MessageBatchMessage<Body = unknown> = {
    id: string;
    timestamp: Date | number;
    attempts: number;
    body: Body;
  };
  export function createExecutionContext(): ExecutionContext;
  export function createMessageBatch<Body = unknown>(
    queueName: string,
    messages: MessageBatchMessage<Body>[]
  ): MessageBatch<Body>;
  export interface QueueResult {
    outcome: string;
    ackAll: boolean;
    retryBatch: { retry: boolean; delaySeconds?: number };
    explicitAcks: string[];
    retryMessages: { msgId: string; delaySeconds?: number }[];
  }
  export function getQueueResult(batch: MessageBatch, ctx: ExecutionContext): Promise<QueueResult>;
  export function waitOnExecutionContext(ctx: ExecutionContext): Promise<void>;
}
