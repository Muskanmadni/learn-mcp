import { checkWriteLimit, rateLimitError } from "./user-state.js";
import { findReport, reportResult, startReport, type ReportRow } from "./reports.js";
import type { TenantContext } from "./tenant.js";
import {
  clearInputRequest,
  getCancelReason,
  getInputRequest,
  getProgress,
} from "./task-store.js";
import { query } from "./db.js";
import { canManageReport, cancelReportTask } from "./report-cancel.js";

/** Standard MCP extension name for Tasks. */
export const TASKS_EXTENSION = "io.modelcontextprotocol/tasks";
const TTL_MS = 600_000;
const POLL_INTERVAL_MS = 1000;

interface RpcRequest {
  jsonrpc: "2.0";
  id?: string | number;
  method: string;
  params?: Record<string, unknown>;
}

function ok(id: RpcRequest["id"], result: Record<string, unknown>): Response {
  return Response.json({ jsonrpc: "2.0", id: id ?? null, result });
}

function err(id: RpcRequest["id"], code: number, message: string): Response {
  return Response.json({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
}

function clientSupportsTasks(req: RpcRequest): boolean {
  const meta = req.params?._meta as Record<string, unknown> | undefined;
  const capabilities = meta?.["io.modelcontextprotocol/clientCapabilities"] as
    | { extensions?: Record<string, unknown> }
    | undefined;
  return Boolean(capabilities?.extensions?.[TASKS_EXTENSION]);
}

function taskObject(taskId: string, status: string, row?: ReportRow, extra: Record<string, unknown> = {}) {
  return {
    taskId,
    status,
    ttlMs: TTL_MS,
    pollIntervalMs: POLL_INTERVAL_MS,
    createdAt: row?.created_at ?? new Date().toISOString(),
    lastUpdatedAt: row?.updated_at ?? new Date().toISOString(),
    ...extra,
  };
}

async function isMember(env: Env, orgId: string, userId: string): Promise<boolean> {
  return Boolean(
    await env.AUTH_DB.prepare("SELECT 1 FROM member WHERE organizationId=? AND userId=?")
      .bind(orgId, userId)
      .first()
  );
}

/** Map the durable Workflow instance + report row + KV progress into a task state. */
async function currentTask(env: Env, tenant: TenantContext, row: ReportRow) {
  let instanceStatus: {
    status: string;
    error?: { message: string };
  } = { status: "unknown" };
  try {
    instanceStatus = (await (await env.SALES_REPORT.get(row.run_id)).status()) as typeof instanceStatus;
  } catch {
    instanceStatus = { status: "unknown" };
  }
  const statusMessage =
    (await getProgress(env, tenant.orgId, row.run_id)) ?? `Database status: ${row.status}`;
  const cancelReason = await getCancelReason(env, tenant.orgId, row.run_id);
  const inputRequest = await getInputRequest(env, tenant.orgId, row.run_id);

  if (row.status === "cancelled" || cancelReason || instanceStatus.status === "terminated") {
    return taskObject(row.run_id, "cancelled", row, {
      statusMessage: cancelReason ?? "Cancelled by the task owner",
      result: { content: [{ type: "text", text: cancelReason ?? "Task cancelled." }] },
    });
  }
  if (instanceStatus.status === "complete") {
    if (row.status === "refused" || row.status === "expired") {
      return taskObject(row.run_id, "failed", row, {
        statusMessage: row.reason ?? row.status,
        error: { code: -32603, message: row.reason ?? "Report was not published." },
      });
    }
    return taskObject(row.run_id, "completed", row, {
      statusMessage,
      result: reportResult(row),
    });
  }
  if (instanceStatus.status === "errored") {
    return taskObject(row.run_id, "failed", row, {
      statusMessage: instanceStatus.error?.message ?? "Workflow errored",
      error: { code: -32603, message: instanceStatus.error?.message ?? "Workflow errored." },
    });
  }
  if (instanceStatus.status === "waiting" && inputRequest) {
    return taskObject(row.run_id, "input_required", row, {
      statusMessage,
      inputRequests: { confirm: inputRequest },
    });
  }
  return taskObject(row.run_id, "working", row, { statusMessage });
}

async function dispatch(req: RpcRequest, tenant: TenantContext, env: Env): Promise<Response | undefined> {
  switch (req.method) {
    case "tools/call": {
      if (req.params?.name !== "generate_sales_report" || !clientSupportsTasks(req)) {
        return undefined;
      }
      const limit = await checkWriteLimit(env, tenant.orgId, tenant.userId);
      if (!limit.allowed) return err(req.id, -32603, rateLimitError(limit.retryAfterMs, limit.windowMin).content[0]!.text);
      const { reportId, runId } = await startReport(env, tenant);
      const task = taskObject(runId, "working", undefined, {
        statusMessage: `Started report ${reportId}; workflow is queued`,
        reportId,
      });
      return ok(req.id, { resultType: "task", ...task, task });
    }

    case "tasks/get":
    case "tasks/result": {
      const taskId = String(req.params?.taskId ?? "");
      const row = await findReport(env, tenant, taskId, false);
      if (!row || !(await canManageReport(env, tenant, row))) {
        return err(req.id, -32602, "Unknown task.");
      }
      const task = await currentTask(env, tenant, row);
      if (req.method === "tasks/result") {
        if (task.status !== "completed") {
          return err(req.id, -32602, `Task is ${task.status}, not completed.`);
        }
        return ok(req.id, (task as Record<string, unknown>).result as Record<string, unknown>);
      }
      return ok(req.id, task);
    }

    case "tasks/update": {
      const taskId = String(req.params?.taskId ?? "");
      const row = await findReport(env, tenant, taskId, false);
      if (!row || !(await canManageReport(env, tenant, row))) {
        return err(req.id, -32602, "Unknown task.");
      }
      // Authority at run time: the starter must still belong to this company.
      if (!(await isMember(env, tenant.orgId, row.started_by))) {
        await cancelReportTask(env, tenant, row, "Task cancelled: starter is no longer a member of this company.");
        return ok(req.id, {});
      }
      const responses = req.params?.inputResponses as Record<string, { confirm?: string | boolean }> | undefined;
      const answer = responses?.confirm?.confirm;
      const accepted =
        answer === true ||
        String(answer ?? "").trim().toLowerCase() === "yes" ||
        String(answer ?? "").trim().toLowerCase() === "true";
      if (!accepted) {
        await cancelReportTask(env, tenant, row, "Confirmation declined by the task owner.");
        return ok(req.id, {});
      }
      try {
        await (await env.SALES_REPORT.get(row.run_id)).sendEvent({
          type: "report-approved",
          payload: { approverUserId: tenant.userId, decision: "approve" },
        });
      } catch {
        return err(req.id, -32603, "Could not deliver the confirmation to the workflow run.");
      }
      await clearInputRequest(env, tenant.orgId, row.run_id);
      return ok(req.id, {});
    }

    case "tasks/cancel": {
      const taskId = String(req.params?.taskId ?? "");
      const row = await findReport(env, tenant, taskId, false);
      if (!row || !(await canManageReport(env, tenant, row))) {
        return err(req.id, -32602, "Unknown task.");
      }
      await cancelReportTask(env, tenant, row, "Cancelled by the task owner.");
      return ok(
        req.id,
        taskObject(row.run_id, "cancelled", row, { statusMessage: "Cancelled by the task owner." })
      );
    }

    case "tasks/list": {
      const rows = await query<ReportRow>(
        env,
        "SELECT report_id, run_id, started_by, status, summary, reason, approved_by, created_at, updated_at FROM reports WHERE org_id=$1 ORDER BY created_at DESC LIMIT 25",
        [tenant.orgId],
        tenant
      );
      const visible: ReportRow[] = [];
      for (const row of rows) {
        if (await canManageReport(env, tenant, row)) visible.push(row);
      }
      const tasks = await Promise.all(visible.map((row) => currentTask(env, tenant, row)));
      return ok(req.id, { tasks });
    }

    default:
      return undefined;
  }
}

/**
 * HTTP-level interceptor for the Tasks extension. The installed MCP SDK v2 has
 * no runtime for the 2026 Tasks wire vocabulary, so this handles the extension's
 * JSON-RPC methods before delegating every other request to createMcpHandler.
 * Returns null when the request should pass through unchanged.
 */
export async function handleTasksRpc(
  request: Request,
  bodyText: string,
  tenant: TenantContext,
  env: Env,
  passthrough: (bodyText: string) => Promise<Response>
): Promise<Response | null> {
  if (request.method !== "POST") return null;
  let parsed: RpcRequest;
  try {
    parsed = JSON.parse(bodyText) as RpcRequest;
  } catch {
    return null;
  }
  if (!parsed || parsed.jsonrpc !== "2.0" || typeof parsed.method !== "string") return null;

  if (parsed.method === "server/discover") {
    const response = await passthrough(bodyText);
    const body = (await response.json()) as {
      jsonrpc: "2.0";
      id?: string | number;
      result?: Record<string, unknown>;
    };
    if (!body.result) return response;
    const capabilities = (body.result.capabilities ?? {}) as Record<string, unknown>;
    const extensions = (capabilities.extensions ?? {}) as Record<string, unknown>;
    extensions[TASKS_EXTENSION] = {};
    capabilities.extensions = extensions;
    body.result.capabilities = capabilities;
    return Response.json(body);
  }

  const ours = [
    "tools/call",
    "tasks/get",
    "tasks/result",
    "tasks/update",
    "tasks/cancel",
    "tasks/list",
  ];
  if (!ours.includes(parsed.method)) return null;
  return (await dispatch(parsed, tenant, env)) ?? null;
}
