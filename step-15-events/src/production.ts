import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { forTenant, query } from "./db.js";
import type { TenantContext } from "./tenant.js";
import { insertOrder, OrderWriteError } from "./order-write.js";
import { publishOutbox } from "./event-outbox.js";
import { checkWriteLimit, rateLimitError } from "./user-state.js";

const dateString = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use an ISO date like 2026-03-08.")
  .describe("ISO date, YYYY-MM-DD.");

const listOrdersInput = z.object({
  limit: z.number().int().min(1).max(50).default(20).describe("Rows per page, 1-50 (default 20). Keep pages small."),
  cursor: z.string().trim().max(200).optional().describe("Opaque cursor from a previous list_orders call."),
  from: dateString.optional().describe("Only orders on or after this date."),
  to: dateString.optional().describe("Only orders on or before this date."),
  customer: z.string().trim().min(1).max(120).optional().describe("Customer name fragment to filter by."),
  product: z.string().trim().min(1).max(120).optional().describe("Product name fragment to filter by."),
});

const listOrdersOutput = z.object({
  orders: z.array(
    z.object({
      orderId: z.string(),
      orderDate: z.string(),
      customer: z.string(),
      itemCount: z.number().int(),
      total: z.string(),
    })
  ),
  nextCursor: z.string().nullable(),
  count: z.number().int(),
});

const summaryInput = z.object({
  groupBy: z.enum(["month", "product", "customer"]).describe("Group the totals by month, product or customer."),
});

const createOrderInput = z.object({
  customerName: z.string().trim().min(1).max(120).describe("The customer's name, e.g. 'Karachi Foods'. The server resolves the id."),
  orderDate: dateString.optional().describe("Defaults to today."),
  items: z
    .array(
      z.object({
        productName: z.string().trim().min(1).max(120).describe("The product's name, e.g. 'Widget A'. The server resolves the id."),
        quantity: z.number().int().min(1).max(1000),
      })
    )
    .min(1)
    .max(50)
    .describe("One to fifty order lines."),
});

class NotFoundInCompany extends Error {
  constructor() {
    super("No such customer or product in your company.");
  }
}

class AmbiguousName extends Error {
  constructor() {
    super("More than one match; give a more specific name.");
  }
}

function recoverable(message: string, nextStep: string) {
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: `${message} What to do: ${nextStep}` }],
  };
}

/** Production tools: paginated reads, small summaries and one atomic write. */
export function registerProductionTools(
  server: McpServer,
  env: Env,
  ctx: TenantContext
): void {
  const orgId = ctx.orgId;
  registerAppTool(server,
    "list_orders",
    {
      title: "List Orders (paged)",
      description:
        "List your company's orders a page at a time, newest first by order id, with optional date, customer and product filters. Use when the user wants to page through orders or find a particular one. Returns short rows and a cursor, never a whole table.",
      inputSchema: listOrdersInput,
      _meta: { ui: { resourceUri: "ui://widgets/orders-table.html" } },
      outputSchema: listOrdersOutput,
      annotations: {
        title: "List Orders (paged)",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ limit, cursor, from, to, customer, product }) => {
      const sql = `
        SELECT o.order_id AS "orderId", o.order_date::text AS "orderDate", c.name AS customer,
               COUNT(*)::int AS "itemCount", ROUND(SUM(oi.quantity * oi.unit_price), 2)::text AS total
        FROM orders o
        JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
        JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
        WHERE o.org_id = $1
          AND ($2::text IS NULL OR o.order_id > $2)
          AND ($3::date IS NULL OR o.order_date >= $3)
          AND ($4::date IS NULL OR o.order_date <= $4)
          AND ($5::text IS NULL OR c.name ILIKE '%' || $5 || '%')
          AND ($6::text IS NULL OR EXISTS (
                SELECT 1 FROM order_items x
                JOIN products p ON p.org_id = x.org_id AND p.product_id = x.product_id
                WHERE x.org_id = o.org_id AND x.order_id = o.order_id AND p.name ILIKE '%' || $6 || '%'
          ))
        GROUP BY o.order_id, o.order_date, c.name
        ORDER BY o.order_id
        LIMIT $7`;
      const rows = await query<{
        orderId: string;
        orderDate: string;
        customer: string;
        itemCount: number;
        total: string;
      }>(env, sql, [orgId, cursor ?? null, from ?? null, to ?? null, customer ?? null, product ?? null, limit + 1], ctx);

      const hasMore = rows.length > limit;
      const page = hasMore ? rows.slice(0, limit) : rows;
      const nextCursor = hasMore ? page[page.length - 1]!.orderId : null;
      // Put the rows in the text summary too: some hosts do not render
      // structuredContent to the user, and the model must always see the page.
      const lines = page.map(
        (row, index) =>
          `${index + 1}. ${row.orderId} | ${row.orderDate} | ${row.customer} | ${row.itemCount} item(s) | ${row.total}`
      );
      const text = [
        `${page.length} order(s) on this page${hasMore ? " (more available)" : ""}.`,
        ...lines,
        nextCursor ? `nextCursor: ${nextCursor} — pass this as "cursor" for the next page.` : "No more pages.",
      ].join("\n");

      return {
        content: [
          {
            type: "text" as const,
            text,
          },
        ],
        structuredContent: {
          orders: page,
          nextCursor,
          count: page.length,
        },
      };
    }
  );

  registerAppTool(server,
    "get_sales_summary",
    {
      title: "Get Sales Summary",
      description:
        "Get small totals by month, product or customer for your company. Use when the user asks for totals or a quick overview instead of individual orders.",
      inputSchema: summaryInput,
      _meta: { ui: { resourceUri: "ui://widgets/sales-chart.html" } },
      annotations: {
        title: "Get Sales Summary",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ groupBy }) => {
      const sql = {
        month: `
          SELECT to_char(o.order_date, 'YYYY-MM') AS period,
                 ROUND(SUM(oi.quantity * oi.unit_price), 2)::text AS total
          FROM orders o JOIN order_items oi ON oi.org_id=o.org_id AND oi.order_id=o.order_id
          WHERE o.org_id=$1 GROUP BY 1 ORDER BY 1`,
        product: `
          SELECT p.name AS period, ROUND(SUM(oi.quantity * oi.unit_price), 2)::text AS total
          FROM order_items oi JOIN products p ON p.org_id=oi.org_id AND p.product_id=oi.product_id
          WHERE oi.org_id=$1 GROUP BY 1 ORDER BY total DESC LIMIT 50`,
        customer: `
          SELECT c.name AS period, ROUND(SUM(oi.quantity * oi.unit_price), 2)::text AS total
          FROM orders o
          JOIN customers c ON c.org_id=o.org_id AND c.customer_id=o.customer_id
          JOIN order_items oi ON oi.org_id=o.org_id AND oi.order_id=o.order_id
          WHERE o.org_id=$1 GROUP BY 1 ORDER BY total DESC LIMIT 50`,
      }[groupBy];
      const rows = await query<{ period: string; total: string }>(env, sql, [orgId], ctx);
      const lines = rows.map((row, index) => `${index + 1}. ${row.period}: ${row.total}`);
      return {
        content: [
          {
            type: "text" as const,
            text: [`${groupBy}: ${rows.length} group(s).`, ...lines].join("\n"),
          },
        ],
        structuredContent: { groupBy, rows },
      };
    }
  );

  registerAppTool(server,
    "create_order",
    {
      title: "Create an Order",
      description:
        "Record a new order for a customer of your company, with one or more product lines. Give the customer NAME and product NAMES (not ids) — the server resolves them inside your company. Use only when the user explicitly asks to create or record an order. Copies today's catalog price onto each line and commits the header and lines together.",
      inputSchema: createOrderInput,
      _meta: { ui: { resourceUri: "ui://widgets/order-form.html" } },
      outputSchema: z.object({
        orderId: z.string(),
        itemCount: z.number().int(),
        total: z.string(),
      }),
      annotations: {
        title: "Create an Order",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ customerName, orderDate, items }) => {
      const limit = await checkWriteLimit(env, ctx.orgId, ctx.userId);
      if (!limit.allowed) return rateLimitError(limit.retryAfterMs, limit.windowMin);
      try {
        const result = await insertOrder(env, ctx, customerName, items, orderDate);
        // Delivery happens through the queue, never inside this tool call.
        await publishOutbox(env, ctx).catch((error) =>
          console.error("Event outbox publish failed; row stays pending:", (error as Error).message)
        );
        return {
          content: [
            {
              type: "text" as const,
              text: `Created order ${result.orderId} with ${result.itemCount} line(s), total ${result.total}. This wrote only within your company.`,
            },
          ],
          structuredContent: result,
        };
      } catch (error) {
        if (error instanceof OrderWriteError) {
          return recoverable(error.message, "Ask the user to confirm the exact name; nothing was saved.");
        }
        throw error;
      }
    }
  );
}
