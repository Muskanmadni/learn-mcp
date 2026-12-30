import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { insertOrder, OrderWriteError } from "./order-write.js";
import type { TenantContext } from "./tenant.js";
import { checkWriteLimit, rateLimitError, userStateName, type DraftOrder } from "./user-state.js";

const addInput = z.object({
  customerName: z.string().trim().min(1).max(120).describe("Customer name for this draft, e.g. 'Karachi Foods'."),
  productName: z.string().trim().min(1).max(120).describe("Product name, e.g. 'Widget A'."),
  quantity: z.number().int().min(1).max(1000),
});

function draftText(draft: DraftOrder | null): string {
  if (!draft || draft.items.length === 0) return "Your draft order is empty.";
  return [
    `Draft for ${draft.customerName}:`,
    ...draft.items.map((item) => `- ${item.productName} x ${item.quantity}`),
    "Call view_draft to review it or submit_draft to save the order.",
  ].join("\n");
}

/** Multi-call draft order and per-user rate limit backed by UserState DOs. */
export function registerDraftTools(
  server: McpServer,
  env: Env,
  ctx: TenantContext
): void {
  const stub = () => env.USER_STATE.get(env.USER_STATE.idFromName(userStateName(ctx.orgId, ctx.userId)));

  server.registerTool(
    "add_to_draft",
    {
      title: "Add an Item to the Draft Order",
      description:
        "Add or update one line in your draft order, which persists between chat messages. Use when the user is building an order over several messages. Does not save the order; call view_draft or submit_draft afterwards.",
      inputSchema: addInput,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ customerName, productName, quantity }) => {
      const limit = await checkWriteLimit(env, ctx.orgId, ctx.userId);
      if (!limit.allowed) return rateLimitError(limit.retryAfterMs, limit.windowMin);
      try {
        const draft = await stub().addItem(customerName, productName, quantity);
        return {
          content: [{ type: "text" as const, text: draftText(draft) }],
          structuredContent: { draft },
        };
      } catch (error) {
        return {
          isError: true as const,
          content: [{ type: "text" as const, text: `${(error as Error).message} What to do: use fewer lines and try again.` }],
        };
      }
    }
  );

  server.registerTool(
    "view_draft",
    {
      title: "View the Draft Order",
      description:
        "Show your current draft order and its lines. Use before submit_draft or when the user asks what is in their draft. Read-only.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      const draft = await stub().getDraft();
      return {
        content: [{ type: "text" as const, text: draftText(draft) }],
        structuredContent: { draft },
      };
    }
  );

  server.registerTool(
    "clear_draft",
    {
      title: "Clear the Draft Order",
      description:
        "Delete your draft order without saving it. Use only when the user explicitly asks to discard or clear their draft.",
      inputSchema: z.object({
        confirmationToken: z.string().trim().max(500).optional().describe("Sealed confirmation token from the first call, for clients without elicitation."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      const limit = await checkWriteLimit(env, ctx.orgId, ctx.userId);
      if (!limit.allowed) return rateLimitError(limit.retryAfterMs, limit.windowMin);
      await stub().clearDraft();
      return {
        content: [{ type: "text" as const, text: "Draft cleared. Nothing was saved to your orders." }],
        structuredContent: { cleared: true },
      };
    }
  );

  server.registerTool(
    "submit_draft",
    {
      title: "Submit the Draft Order",
      description:
        "Validate your draft and save it as an order in Neon, then clear the draft. Use when the user confirms the draft. Retrying after a successful save returns the same order id instead of creating a duplicate.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        orderId: z.string(),
        itemCount: z.number().int(),
        total: z.string(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async () => {
      const limit = await checkWriteLimit(env, ctx.orgId, ctx.userId);
      if (!limit.allowed) return rateLimitError(limit.retryAfterMs, limit.windowMin);

      const { draft, busy } = await stub().beginSubmit();
      if (busy) {
        return {
          isError: true as const,
          content: [{ type: "text" as const, text: "A submission is already in progress. Wait a moment and call submit_draft again; it will not create a duplicate." }],
        };
      }
      if (!draft || draft.items.length === 0) {
        return {
          isError: true as const,
          content: [{ type: "text" as const, text: "Your draft is empty. What to do: call add_to_draft first." }],
        };
      }
      if (draft.submittedOrderId) {
        return {
          content: [{ type: "text" as const, text: `This draft was already saved as order ${draft.submittedOrderId}. No duplicate was created.` }],
          structuredContent: { orderId: draft.submittedOrderId, itemCount: draft.items.length, total: "0.00" },
        };
      }
      try {
        const result = await insertOrder(env, ctx, draft.customerName, draft.items);
        await stub().markSubmitted(result.orderId);
        return {
          content: [{ type: "text" as const, text: `Saved order ${result.orderId} with ${result.itemCount} line(s), total ${result.total}. Draft cleared.` }],
          structuredContent: result,
        };
      } catch (error) {
        await stub().abortSubmit();
        const message = error instanceof OrderWriteError ? error.message : "Could not save the order.";
        return {
          isError: true as const,
          content: [{ type: "text" as const, text: `${message} What to do: check the customer and product names, then retry; the draft is still intact.` }],
        };
      }
    }
  );
}
