import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { query } from "./db.js";
import { withSpan } from "./observability.js";
import type { ReportParams } from "./report-workflow.js";
import type { TenantContext } from "./tenant.js";
import { clearInputRequest } from "./task-store.js";
import { canManageReport, cancelReportTask, findReportByRef } from "./report-cancel.js";
import { checkWriteLimit, rateLimitError } from "./user-state.js";

export interface ReportRow {
  report_id: string;
  run_id: string;
  started_by: string;
  status: string;
  summary: string | null;
  reason: string | null;
  approved_by: string | null;
  created_at: string;
  updated_at: string;
}

/** Start the step 13 Workflow with the step 7 tenant envelope. */
export async function startReport(env: Env, ctx: TenantContext): Promise<{ reportId: string; runId: string }> {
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
      tiers[0]?.database_binding === "HYPERDRIVE_ENTERPRISE" ? "HYPERDRIVE_ENTERPRISE" : "HYPERDRIVE",
    reportId: `RPT-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
    runId: `report-${crypto.randomUUID()}`,
  };
  const instance = await withSpan(
    "workflow.create",
    { workflow: "SALES_REPORT", org: ctx.orgId, requestId: ctx.requestId },
    () => env.SALES_REPORT.create({ id: params.runId, params })
  );
  return { reportId: params.reportId, runId: instance.id };
}

/** Only the company's row is visible; RLS is forced on every query through the tenant router. */
export async function findReport(
  env: Env,
  ctx: TenantContext,
  runId: string,
  requireStarter = true
): Promise<ReportRow | undefined> {
  const rows = await query<ReportRow>(
    env,
    `SELECT report_id, run_id, started_by, status, summary, reason, approved_by, created_at, updated_at
     FROM reports WHERE org_id=$1 AND run_id=$2${requireStarter ? " AND started_by=$3" : ""}`,
    requireStarter ? [ctx.orgId, runId, ctx.userId] : [ctx.orgId, runId],
    ctx
  );
  return rows[0];
}

/** The result a client receives from tasks/get when a report task completes. */
export function reportResult(row: ReportRow) {
  const summary = row.summary ? (JSON.parse(row.summary) as Record<string, unknown>) : null;
  return {
    content: [
      {
        type: "text" as const,
        text: `Report ${row.report_id} (${row.status}): ${summary ? JSON.stringify(summary) : "no summary"}`,
      },
    ],
    structuredContent: {
      reportId: row.report_id,
      runId: row.run_id,
      status: row.status,
      summary,
      reason: row.reason,
      taskStatusUri: "ui://widgets/task-status.html",
    },
  };
}

/** Three plain tools drive the durable workflow in every MCP client. */
export function registerReportTools(server: McpServer, env: Env, ctx: TenantContext): void {
  const startTool = async () => {
    const limit = await checkWriteLimit(env, ctx.orgId, ctx.userId);
    if (!limit.allowed) return rateLimitError(limit.retryAfterMs, limit.windowMin);
    const { reportId, runId } = await startReport(env, ctx);
    return {
      content: [
        {
          type: "text" as const,
          text: `Started report ${reportId}, run ID ${runId}. Call get_report_status to follow progress; an admin can call approve_report when it is awaiting approval.`,
        },
      ],
      structuredContent: { reportId, runId, taskStatusUri: "ui://widgets/task-status.html" },
    };
  };

  server.registerTool(
    "generate_sales_report",
    {
      title: "Generate a Year-End Sales Report (Task)",
      description:
        "Start a durable background sales report for your company. Clients that support the MCP Tasks extension receive a task handle right away and track it with tasks/get; other clients get the run ID and use get_report_status. The workflow reads a year of orders, computes monthly, product and customer totals, asks for confirmation, then publishes after an admin's approval.",
      inputSchema: z.object({}),
      annotations: {
        title: "Generate a Year-End Sales Report",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    startTool
  );

  server.registerTool(
    "start_sales_report",
    {
      title: "Start a Year-End Sales Report (Fallback)",
      description:
        "Fallback for clients without the Tasks extension: start the durable sales report workflow and return its run ID immediately.",
      inputSchema: z.object({}),
      annotations: {
        title: "Start a Year-End Sales Report",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    startTool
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
      const row = await findReport(env, ctx, runId);
      if (!row) {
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
      let instanceStatus: { status: string; error?: { message: string } } | undefined;
      try {
        instanceStatus = (await (await env.SALES_REPORT.get(runId)).status()) as {
          status: string;
          error?: { message: string };
        };
      } catch {
        instanceStatus = undefined;
      }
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
          summary: row.summary ? JSON.parse(row.summary) : null,
          reason: row.reason,
          taskStatusUri: "ui://widgets/task-status.html",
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
      const row = await findReport(env, ctx, runId, false);
      if (!row) {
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
      await clearInputRequest(env, ctx.orgId, runId);
      return {
        content: [
          {
            type: "text" as const,
            text: `Approval sent for report ${row.report_id}. The publish step will re-check your role and the starter's membership before publishing.`,
          },
        ],
        structuredContent: { runId, approvalSent: true },
      };
    }
  );

  server.registerTool(
    "cancel_report",
    {
      title: "Cancel a Sales Report",
      description:
        "Cancel a sales report you started or one in your company that you manage (admin/owner). Accepts the report ID (RPT-...) or workflow run ID (report-...). Terminates the Workflow run so it can never publish, and marks the report cancelled. Use when the user asks to cancel or stop a report.",
      inputSchema: z.object({
        ref: z
          .string()
          .trim()
          .min(4)
          .max(120)
          .describe("The report ID (RPT-...) or run ID (report-...) to cancel."),
        confirmationToken: z.string().trim().max(500).optional().describe("Sealed confirmation token from the first call, for clients without elicitation."),
      }),
      annotations: {
        title: "Cancel a Sales Report",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ ref }) => {
      const limit = await checkWriteLimit(env, ctx.orgId, ctx.userId);
      if (!limit.allowed) return rateLimitError(limit.retryAfterMs, limit.windowMin);
      const row = await findReportByRef(env, ctx, ref);
      if (!row || !(await canManageReport(env, ctx, row))) {
        return {
          isError: true as const,
          content: [
            {
              type: "text" as const,
              text: "No report with that ID belongs to you in your company, or you are not allowed to cancel it. What to do: check the ID or ask a company admin.",
            },
          ],
        };
      }
      if (row.status === "cancelled") {
        return {
          content: [
            { type: "text" as const, text: `Report ${row.report_id} is already cancelled.` },
          ],
          structuredContent: { reportId: row.report_id, runId: row.run_id, status: "cancelled" },
        };
      }
      if (row.status === "published") {
        return {
          isError: true as const,
          content: [
            {
              type: "text" as const,
              text: `Report ${row.report_id} is already published and cannot be cancelled.`,
            },
          ],
        };
      }
      await cancelReportTask(env, ctx, row, "Cancelled by the task owner.");
      return {
        content: [
          {
            type: "text" as const,
            text: `Cancelled report ${row.report_id} (run ${row.run_id}). The Workflow run was terminated and will not publish.`,
          },
        ],
        structuredContent: { reportId: row.report_id, runId: row.run_id, status: "cancelled" },
      };
    }
  );
}
