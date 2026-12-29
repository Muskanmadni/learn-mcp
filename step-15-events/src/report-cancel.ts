import { query } from "./db.js";
import type { ReportRow } from "./reports.js";
import type { TenantContext } from "./tenant.js";
import { markCancelled, saveProgress } from "./task-store.js";

/** Find a report by its report ID (RPT-...) or Workflow run ID (report-...). */
export async function findReportByRef(
  env: Env,
  tenant: TenantContext,
  ref: string
): Promise<ReportRow | undefined> {
  const rows = await query<ReportRow>(
    env,
    `SELECT report_id, run_id, started_by, status, summary, reason, approved_by, created_at, updated_at
     FROM reports WHERE org_id=$1 AND (report_id=$2 OR run_id=$2) LIMIT 1`,
    [tenant.orgId, ref],
    tenant
  );
  return rows[0];
}

/** Starter or a company admin/owner may manage the task. */
export async function canManageReport(
  env: Env,
  tenant: TenantContext,
  row: ReportRow
): Promise<boolean> {
  if (row.started_by === tenant.userId) return true;
  if (tenant.role !== "admin" && tenant.role !== "owner") return false;
  const member = await env.AUTH_DB.prepare(
    "SELECT role FROM member WHERE organizationId=? AND userId=?"
  )
    .bind(tenant.orgId, tenant.userId)
    .first<{ role: string }>();
  const roles = (member?.role ?? "").replace(/[\[\]"]/g, "").split(",");
  return roles.includes("admin") || roles.includes("owner");
}

/** One cancellation path for both tasks/cancel and the cancel_report tool. */
export async function cancelReportTask(
  env: Env,
  tenant: TenantContext,
  row: ReportRow,
  reason: string
): Promise<void> {
  try {
    await (await env.SALES_REPORT.get(row.run_id)).terminate();
  } catch {
    // The run may have finished already; the database status is authoritative.
  }
  await query(
    env,
    "UPDATE reports SET status='cancelled', reason=$3, updated_at=now() WHERE org_id=$1 AND report_id=$2",
    [tenant.orgId, row.report_id, reason],
    tenant
  );
  await markCancelled(env, tenant, row.run_id, reason);
  await saveProgress(env, tenant, row.run_id, reason);
}
