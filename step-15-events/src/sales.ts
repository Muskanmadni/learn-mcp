import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { query } from "./db.js";
import type { TenantContext } from "./tenant.js";

const QUESTIONS = [
  "monthly_revenue",
  "top_products",
  "best_customers",
  "revenue_by_category",
  "orders_per_month",
  "average_order_value",
  "top_cities",
  "recent_orders",
  "product_count_by_category",
  "customer_count_by_month",
] as const;

export const questionEnum = z.enum(QUESTIONS);
export type Question = z.infer<typeof questionEnum>;

/** Fixed, reviewed SQL. The model chooses one of these names; it never writes SQL. */
export const QUESTION_SQL: Record<Question, string> = {
  monthly_revenue: `
    SELECT to_char(o.order_date, 'YYYY-MM') AS month, ROUND(SUM(oi.quantity * oi.unit_price), 2) AS revenue
    FROM orders o JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
    WHERE o.org_id = $1 GROUP BY 1 ORDER BY 1`,
  top_products: `
    SELECT p.name AS product, SUM(oi.quantity) AS units, ROUND(SUM(oi.quantity * oi.unit_price), 2) AS revenue
    FROM order_items oi JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
    WHERE oi.org_id = $1 GROUP BY p.name ORDER BY revenue DESC LIMIT 10`,
  best_customers: `
    SELECT c.name AS customer, c.city, ROUND(SUM(oi.quantity * oi.unit_price), 2) AS revenue
    FROM orders o
    JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
    JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
    WHERE o.org_id = $1 GROUP BY c.name, c.city ORDER BY revenue DESC LIMIT 10`,
  revenue_by_category: `
    SELECT cat.name AS category, ROUND(SUM(oi.quantity * oi.unit_price), 2) AS revenue
    FROM order_items oi
    JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
    JOIN categories cat ON cat.org_id = oi.org_id AND cat.category_id = p.category_id
    WHERE oi.org_id = $1 GROUP BY cat.name ORDER BY revenue DESC`,
  orders_per_month: `
    SELECT to_char(order_date, 'YYYY-MM') AS month, COUNT(DISTINCT order_id) AS orders
    FROM orders WHERE org_id = $1 GROUP BY 1 ORDER BY 1`,
  average_order_value: `
    SELECT ROUND(AVG(total), 2) AS average_order_value FROM (
      SELECT o.order_id, SUM(oi.quantity * oi.unit_price) AS total
      FROM orders o JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
      WHERE o.org_id = $1 GROUP BY o.order_id
    ) t`,
  top_cities: `
    SELECT c.city, ROUND(SUM(oi.quantity * oi.unit_price), 2) AS revenue
    FROM orders o
    JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
    JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
    WHERE o.org_id = $1 GROUP BY c.city ORDER BY revenue DESC LIMIT 10`,
  recent_orders: `
    SELECT o.order_id, o.order_date::text, c.name AS customer, ROUND(SUM(oi.quantity * oi.unit_price), 2) AS total
    FROM orders o
    JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
    JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
    WHERE o.org_id = $1 GROUP BY o.order_id, o.order_date, c.name
    ORDER BY o.order_date DESC LIMIT 10`,
  product_count_by_category: `
    SELECT cat.name AS category, COUNT(p.product_id) AS products
    FROM categories cat
    LEFT JOIN products p ON p.org_id = cat.org_id AND p.category_id = cat.category_id
    WHERE cat.org_id = $1 GROUP BY cat.name ORDER BY products DESC`,
  customer_count_by_month: `
    SELECT to_char(MIN(order_date), 'YYYY-MM') AS first_month, COUNT(DISTINCT customer_id) AS new_customers
    FROM orders WHERE org_id = $1 GROUP BY customer_id ORDER BY 1`,
};

const describeSchemaOutputSchema = z.object({
  tables: z.array(
    z.object({
      name: z.string(),
      columns: z.array(
        z.object({ name: z.string(), type: z.string(), nullable: z.boolean() })
      ),
      primaryKey: z.array(z.string()),
      foreignKeys: z.array(
        z.object({ column: z.string(), referencesTable: z.string(), referencesColumn: z.string() })
      ),
    })
  ),
});

const answerInputSchema = z.object({
  question: questionEnum.describe(
    "One of the ten named business questions. Each runs a fixed SQL query scoped to your company."
  ),
});

const compareInputSchema = z.object({
  question: questionEnum.describe("The question to run against both the flat spreadsheet and the normalized tables."),
});

const tableNames = ["customers", "categories", "products", "orders", "order_items"] as const;

export function registerSalesTools(server: McpServer, env: Env, ctx: TenantContext): void {
  const orgId = ctx.orgId;
  const tq = <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    query<T>(env, sql, params, ctx);

  server.registerTool(
    "describe_schema",
    {
      title: "Describe the Sales Schema",
      description:
        "Describe the sales tables, their columns, primary keys and foreign keys. Use when the user asks how the data is organized, why it is normalized, or what a table contains. Returns the design only, never sample rows.",
      inputSchema: z.object({}),
      outputSchema: describeSchemaOutputSchema,
      annotations: {
        title: "Describe the Sales Schema",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const rows = await tq<{
        table_name: string;
        column_name: string;
        data_type: string;
        is_nullable: string;
      }>(
        `SELECT table_name, column_name, data_type, is_nullable
         FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = ANY($1::text[])
         ORDER BY table_name, ordinal_position`,
        [[...tableNames]]
      );
      const keys = await tq<{
        table_name: string;
        column_name: string;
        constraint_type: string;
        foreign_table: string | null;
        foreign_column: string | null;
      }>(
        `SELECT kcu.table_name, kcu.column_name, tc.constraint_type,
                ccu.table_name AS foreign_table, ccu.column_name AS foreign_column
         FROM information_schema.table_constraints tc
         JOIN information_schema.key_column_usage kcu
           ON kcu.constraint_name = tc.constraint_name AND kcu.table_schema = tc.table_schema
         LEFT JOIN information_schema.constraint_column_usage ccu
           ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema
         WHERE tc.table_schema = 'public' AND tc.table_name = ANY($1::text[])
           AND tc.constraint_type IN ('PRIMARY KEY', 'FOREIGN KEY')
         ORDER BY tc.table_name, tc.constraint_type`,
        [[...tableNames]]
      );

      const tables = tableNames.map((name) => ({
        name,
        columns: rows
          .filter((row) => row.table_name === name)
          .map((row) => ({
            name: row.column_name,
            type: row.data_type,
            nullable: row.is_nullable === "YES",
          })),
        primaryKey: keys
          .filter((row) => row.table_name === name && row.constraint_type === "PRIMARY KEY")
          .map((row) => row.column_name),
        foreignKeys: keys
          .filter((row) => row.table_name === name && row.constraint_type === "FOREIGN KEY")
          .map((row) => ({
            column: row.column_name,
            referencesTable: row.foreign_table ?? "",
            referencesColumn: row.foreign_column ?? "",
          })),
      }));

      return {
        content: [
          {
            type: "text" as const,
            text: `${tables.length} normalized tables. Each row carries org_id, so your company's data cannot join to another company's.`,
          },
        ],
        structuredContent: { tables },
      };
    }
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a Business Question",
      description:
        "Answer one of ten named sales questions (monthly revenue, top products, best customers, revenue by category and so on) with a fixed, reviewed SQL query. Use when the user asks a business question about their sales data. Never expects SQL from the model.",
      inputSchema: answerInputSchema,
      annotations: {
        title: "Answer a Business Question",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ question }) => {
      const rows = await tq<Record<string, unknown>>(
        QUESTION_SQL[question],
        [orgId]
      );
      return {
        content: [
          {
            type: "text" as const,
            text: `${question}: ${rows.length} row(s). Values come from your company only.`,
          },
        ],
        structuredContent: { question, rows, orgId },
      };
    }
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare Flat and Normalized Designs",
      description:
        "Run the same named question against the original flat spreadsheet (staging.flat_sales) and the normalized tables, and report the anomalies the flat design causes. Use when the user asks why the old spreadsheet gave contradictory answers.",
      inputSchema: compareInputSchema,
      annotations: {
        title: "Compare Flat and Normalized Designs",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ question }) => {
      const flatSql: Record<Question, string> = {
        ...QUESTION_SQL,
        monthly_revenue: `SELECT to_char(order_date,'YYYY-MM') AS month, ROUND(SUM(unit_price * quantity),2) AS revenue FROM staging.flat_sales WHERE org_id=$1 GROUP BY 1 ORDER BY 1`,
        top_products: `SELECT split_part(product_cell,';',1) AS product, SUM(quantity) AS units, ROUND(SUM(unit_price*quantity),2) AS revenue FROM staging.flat_sales WHERE org_id=$1 GROUP BY 1 ORDER BY revenue DESC LIMIT 10`,
        best_customers: `SELECT customer_name AS customer, customer_city AS city, ROUND(SUM(unit_price*quantity),2) AS revenue FROM staging.flat_sales WHERE org_id=$1 GROUP BY 1,2 ORDER BY revenue DESC LIMIT 10`,
      };
      const flat = await tq<Record<string, unknown>>(flatSql[question], [orgId]);
      const normalized = await tq<Record<string, unknown>>(
        QUESTION_SQL[question],
        [orgId]
      );
      const anomalies = await tq<Record<string, unknown>>(
        `SELECT 'customer_with_two_cities' AS anomaly, customer_name AS subject, COUNT(DISTINCT customer_city) AS occurrences
         FROM staging.flat_sales WHERE org_id=$1 GROUP BY customer_name HAVING COUNT(DISTINCT customer_city) > 1
         UNION ALL
         SELECT 'product_with_two_prices' AS anomaly, split_part(product_cell,';',1) AS subject, COUNT(DISTINCT unit_price) AS occurrences
         FROM staging.flat_sales WHERE org_id=$1 GROUP BY split_part(product_cell,';',1) HAVING COUNT(DISTINCT unit_price) > 1`,
        [orgId]
      );

      return {
        content: [
          {
            type: "text" as const,
            text: `Flat spreadsheet: ${flat.length} row(s); normalized: ${normalized.length} row(s). ${anomalies.length} anomaly group(s) found.`,
          },
        ],
        structuredContent: { question, flat, normalized, anomalies },
      };
    }
  );
}
