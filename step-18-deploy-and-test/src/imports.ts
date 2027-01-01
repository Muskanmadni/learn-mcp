import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { CSV_MAX_CHARS, CSV_HEADER, CsvError, IMPORT_BATCH_SIZE, parseCsv } from "./import-csv.js";
import { forTenant, query } from "./db.js";
import { importIdSchema, type ImportMessage } from "./import-queue.js";
import { tenantEnvelope } from "./tenant.js";
import { checkWriteLimit, rateLimitError } from "./user-state.js";
import type { TenantContext } from "./tenant.js";

const bulkImportInput = z.object({
  csvText: z
    .string()
    .min(1)
    .max(CSV_MAX_CHARS, `CSV is too large (max ${CSV_MAX_CHARS} characters).`)
    .describe(
      `CSV text with the header ${CSV_HEADER.join(",")} and up to 1,000 data rows, under ${CSV_MAX_CHARS} characters. One order item per row; use the customer's email and the product's name from your company. Bad rows are reported by get_import_status.`
    ),
});

const getStatusInput = z.object({
  importId: importIdSchema
    .optional()
    .describe("Import id returned by bulk_import_orders. Omit to check your most recent import."),
});

const statusOutput = z.object({
  importId: z.string(),
  status: z.string(),
  totalRows: z.number().int(),
  rowsDone: z.number().int(),
  rowsFailed: z.number().int(),
  batchesDone: z.number().int(),
  batchesTotal: z.number().int(),
  finished: z.boolean(),
  reason: z.string().nullable(),
  failures: z.array(z.object({ csvLine: z.number().int(), error: z.string() })),
  failuresTruncated: z.boolean(),
});

function recoverable(message: string, nextStep: string) {
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: `${message} What to do: ${nextStep}` }],
  };
}

/** Background bulk imports: answer with an import id, then report status from Neon. */
export function registerImportTools(server: McpServer, env: Env, ctx: TenantContext): void {
  server.registerTool(
    "bulk_import_orders",
    {
      title: "Bulk Import Orders",
      description:
        "Queue a CSV of order lines for background import into your company's Neon database and return an import id right away. Requires an owner or admin role. Each row needs order_id, customer_email, order_date (YYYY-MM-DD), product_name, quantity and unit_price. Bad rows are recorded, not thrown; call get_import_status with the returned import id to see progress and failed rows.",
      inputSchema: bulkImportInput,
      outputSchema: z.object({
        importId: z.string(),
        totalRows: z.number().int(),
        batchesTotal: z.number().int(),
        status: z.string(),
      }),
      annotations: {
        title: "Bulk Import Orders",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ csvText }) => {
      if (ctx.role !== "owner" && ctx.role !== "admin") {
        return recoverable(
          `403 Forbidden: your role is "${ctx.role}". Only an owner or admin may import orders.`,
          "Ask a company admin to run the import or grant you the admin role."
        );
      }
      const limit = await checkWriteLimit(env, ctx.orgId, ctx.userId);
      if (!limit.allowed) return rateLimitError(limit.retryAfterMs, limit.windowMin);

      let parsed;
      try {
        parsed = parseCsv(csvText);
      } catch (error) {
        return recoverable(
          error instanceof CsvError ? error.message : "Could not read the CSV.",
          `Fix the CSV header (${CSV_HEADER.join(",")}) and try again; nothing was queued.`
        );
      }

      const importId = `IMP-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
      const batches: ImportMessage[] = [];
      for (let start = 0; start < parsed.rows.length; start += IMPORT_BATCH_SIZE) {
        batches.push({
          importId,
          batchIndex: batches.length,
          tenant: tenantEnvelope(ctx),
          rows: parsed.rows.slice(start, start + IMPORT_BATCH_SIZE).map((row) => ({
            rowNo: row.rowNo,
            orderId: row.cells[0]!,
            customerEmail: row.cells[1]!,
            orderDate: row.cells[2]!,
            productName: row.cells[3]!,
            quantity: row.cells[4]!,
            unitPrice: row.cells[5]!,
          })),
        });
      }

      try {
        await forTenant(env, ctx, async (client) => {
          await client.query(
            `INSERT INTO imports (org_id, import_id, started_by, status, total_rows, batches_total)
             VALUES ($1, $2, $3, 'queued', $4, $5)`,
            [ctx.orgId, importId, ctx.userId, parsed.rows.length, batches.length]
          );
        });
        await env.ORDER_IMPORTS.sendBatch(batches.map((body) => ({ body, contentType: "json" })));
      } catch (error) {
        await forTenant(env, ctx, async (client) => {
          await client.query(
            `UPDATE imports SET status='refused', reason=$3, updated_at=now()
             WHERE org_id=$1 AND import_id=$2`,
            [ctx.orgId, importId, `Could not queue the import: ${(error as Error).message}`.slice(0, 400)]
          );
        }).catch(() => undefined);
        const message = (error as Error).message;
        if (/relation "imports" does not exist/i.test(message)) {
          return recoverable(
            "Bulk imports are not enabled on this company's Neon database yet.",
            "Apply db/migrations/0010_imports.sql to that branch, then try again."
          );
        }
        return recoverable(
          "Could not queue the import batches.",
          "Try again; if it keeps failing, check the queue in the Cloudflare dashboard."
        );
      }

      return {
        content: [
          {
            type: "text" as const,
            text: `Import ${importId} queued: ${parsed.rows.length} row(s) in ${batches.length} batch(es). Call get_import_status with importId "${importId}" until it finishes.`,
          },
        ],
        structuredContent: {
          importId,
          totalRows: parsed.rows.length,
          batchesTotal: batches.length,
          status: "queued",
        },
      };
    }
  );

  server.registerTool(
    "get_import_status",
    {
      title: "Get Bulk Import Status",
      description:
        "Report rows done, rows failed with reasons, and whether a bulk import has finished, for imports you started in your company. Keeps the response small by summarizing at most ten failed rows.",
      inputSchema: getStatusInput,
      outputSchema: statusOutput,
      annotations: {
        title: "Get Bulk Import Status",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ importId }) => {
      const imports = await query<{
        import_id: string;
        status: string;
        total_rows: number;
        rows_done: number;
        rows_failed: number;
        batches_done: number;
        batches_total: number;
        reason: string | null;
      }>(
        env,
        `SELECT import_id, status, total_rows, rows_done, rows_failed, batches_done, batches_total, reason
         FROM imports
         WHERE org_id=$1 AND started_by=$2 AND ($3::text IS NULL OR import_id=$3)
         ORDER BY created_at DESC
         LIMIT 1`,
        [ctx.orgId, ctx.userId, importId ?? null],
        ctx
      );
      const imp = imports[0];
      if (!imp) {
        return recoverable(
          importId ? `No import ${importId} was started by you in this company.` : "You have no imports yet.",
          importId ? "Check the import id and try again." : "Call bulk_import_orders to start one."
        );
      }

      const failures = await query<{ row_no: number; error: string | null }>(
        env,
        `SELECT row_no, error FROM import_rows
         WHERE org_id=$1 AND import_id=$2 AND status='failed'
         ORDER BY row_no
         LIMIT 10`,
        [ctx.orgId, imp.import_id],
        ctx
      );
      const failureLines = failures.map(
        (f) => `CSV line ${f.row_no + 1} (row ${f.row_no}): ${f.error ?? "failed"}`
      );
      const finished =
        imp.status === "completed" ||
        imp.status === "completed_with_errors" ||
        imp.status === "refused" ||
        (imp.batches_total > 0 && imp.batches_done >= imp.batches_total);
      const failuresTruncated = imp.rows_failed > failures.length;

      const text = [
        `Import ${imp.import_id}: ${imp.status}${finished ? " (finished)" : " (still running)"}.`,
        `${imp.rows_done} row(s) done, ${imp.rows_failed} failed, out of ${imp.total_rows} (${imp.batches_done}/${imp.batches_total} batches).`,
        imp.reason ? `Reason: ${imp.reason}` : "",
        ...failureLines,
        failuresTruncated ? `…and ${imp.rows_failed - failures.length} more failed row(s).` : "",
        !finished ? "Call get_import_status again in a moment." : "",
      ]
        .filter(Boolean)
        .join("\n");

      return {
        content: [{ type: "text" as const, text }],
        structuredContent: {
          importId: imp.import_id,
          status: imp.status,
          totalRows: imp.total_rows,
          rowsDone: imp.rows_done,
          rowsFailed: imp.rows_failed,
          batchesDone: imp.batches_done,
          batchesTotal: imp.batches_total,
          finished,
          reason: imp.reason,
          failures: failures.map((f) => ({ csvLine: f.row_no + 1, error: f.error ?? "failed" })),
          failuresTruncated,
        },
      };
    }
  );
}
