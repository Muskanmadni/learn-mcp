import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { query } from "./db.js";
import type { ReportParams } from "./report-workflow.js";
import type { TenantContext } from "./tenant.js";
import { checkWriteLimit, rateLimitError } from "./user-state.js";

interface ReportRow {
  report_id: string;
  run_id: string;
  status: string;
  summary: string | null;
  reason: string | null;
  approved_by: string | null;
}

/** Three plain tools drive the durable workflow in every MCP client. */
export function registerReportTools(
  server: McpServer,
  env: Env,
  ctx: TenantContext
): void {
  server.registerTool(
    "start_sales_report",
    {
      title: "Start a Year-End Sales Report",
      description:
        "Start a durable background sales report for your company and return its run ID immediately. The workflow reads a year of orders, computes monthly, product and customer totals, then waits for an admin's approval before publishing. Use when the user asks for a year-end or full sales report.",
      inputSchema: z.object({}),
      annotations: {
        title: "Start a Year-End Sales Report",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async () => {
      const limit = await checkWriteLimit(env, ctx.orgId, ctx.userId);
      if (!limit.allowed) return rateLimitError(limit.retryAfterMs, limit.windowMin);

      const tiers = await query<{ database_binding: string }>(
        env,
        "SELECT database_binding FROM tenants WHERE org_id=$1",
        [ctx.orgId]
      );
      const params: ReportParams = {
        orgId: ctx.orgId,
        userId: ctx.userId,
        requestId: ctx.requestId,
        databaseBinding:
          tiers[0]?.database_binding === "HYPERDRIVE_ENTERPRISE"
            ? "HYPERDRIVE_ENTERPRISE"
            : "HYPERDRIVE",
        reportId: `RPT-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
        runId: `report-${crypto.randomUUID()}`,
      };
      const instance = await env.SALES_REPORT.create({ id: params.runId, params });
      return {
        content: [
          {
            type: "text" as const,
            text: `Started report ${params.reportId}, run ID ${instance.id}. Call get_report_status to follow progress; an admin can call approve_report when it is awaiting approval.`,
          },
        ],
        structuredContent: { reportId: params.reportId, runId: instance.id },
      };
    }
  );

  server.registerTool(
    "get_report_status",
    {
      title: "Get Sales Report Status",
      description:
        "Check a durable sales report run: its current workflow step, any error, and the short summary when finished. Use only for runs started by you in your company.",
      inputSchema: z.object({
        runId: z.string().trim().min(1).max(120).describe("The run ID returned by start_sales_report."),
      }),
      annotations: {
        title: "Get Sales Report Status",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ runId }) => {
      const rows = await query<ReportRow>(
        env,
        "SELECT report_id, run_id, status, summary, reason, approved_by FROM reports WHERE org_id=$1 AND run_id=$2 AND started_by=$3",
        [ctx.orgId, runId, ctx.userId],
        ctx
      );
      if (rows.length === 0) {
        return {
          isError: true as const,
          content: [
            {
              type: "text" as const,
              text: "No report with that run ID belongs to you in your company. What to do: check the run ID or call start_sales_report.",
            },
          ],
        };
      }
      const row = rows[0]!;
      let instanceStatus: { status: string; error?: { message: string } } | undefined;
      try {
        instanceStatus = (await (await env.SALES_REPORT.get(runId)).status()) as {
          status: string;
          error?: { message: string };
        };
      } catch {
        instanceStatus = undefined;
      }
      const summary = row.summary ? (JSON.parse(row.summary) as Record<string, unknown>) : null;
      return {
        content: [
          {
            type: "text" as const,
            text: `Report ${row.report_id}: database status ${row.status}, workflow status ${instanceStatus?.status ?? "unknown"}.${row.reason ? ` Reason: ${row.reason}` : ""}`,
          },
        ],
        structuredContent: {
          reportId: row.report_id,
          runId,
          status: row.status,
          workflowStatus: instanceStatus?.status ?? "unknown",
          workflowError: instanceStatus?.error?.message ?? null,
          summary,
          reason: row.reason,
        },
      };
    }
  );

  server.registerTool(
    "approve_report",
    {
      title: "Approve a Sales Report",
      description:
        "Admin only. Send the approval event that the report workflow is waiting for, so the publish step can run. Use when an admin approves a finished report.",
      inputSchema: z.object({
        runId: z.string().trim().min(1).max(120).describe("The run ID awaiting approval."),
      }),
      annotations: {
        title: "Approve a Sales Report",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ runId }) => {
      if (ctx.role !== "admin" && ctx.role !== "owner") {
        return {
          isError: true as const,
          content: [
            {
              type: "text" as const,
              text: `403 Forbidden: your role is "${ctx.role}". Only an admin or owner can approve and publish a report.`,
            },
          ],
        };
      }
      const rows = await query<{ report_id: string; status: string }>(
        env,
        "SELECT report_id, status FROM reports WHERE org_id=$1 AND run_id=$2",
        [ctx.orgId, runId],
        ctx
      );
      if (rows.length === 0) {
        return {
          isError: true as const,
          content: [{ type: "text" as const, text: "No report with that run ID belongs to your company." }],
        };
      }
      const instance = await env.SALES_REPORT.get(runId);
      await instance.sendEvent({
        type: "report-approved",
        payload: { approverUserId: ctx.userId, decision: "approve" },
      });
      return {
        content: [
          {
            type: "text" as const,
            text: `Approval sent for report ${rows[0]!.report_id}. The publish step will re-check your role and the starter's membership before publishing.`,
          },
        ],
        structuredContent: { runId, approvalSent: true },
      };
    }
  );
}
