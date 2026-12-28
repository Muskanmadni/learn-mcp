import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { query } from "./db.js";
import type { TenantContext } from "./tenant.js";

/** The step 7 tenant envelope plus the routing decision resolved at start time. */
export interface ReportParams {
  orgId: string;
  userId: string;
  requestId: string;
  databaseBinding: "HYPERDRIVE" | "HYPERDRIVE_ENTERPRISE";
  reportId: string;
  runId: string;
}

export interface ReportSummary {
  monthly: Array<{ month: string; revenue: string }>;
  products: Array<{ product: string; revenue: string }>;
  customers: Array<{ customer: string; revenue: string }>;
  orderLines: number;
}

function tenant(params: ReportParams): TenantContext {
  return {
    orgId: params.orgId,
    userId: params.userId,
    role: "member",
    tier: params.databaseBinding === "HYPERDRIVE_ENTERPRISE" ? "enterprise" : "shared",
    databaseBinding: params.databaseBinding,
    requestId: params.requestId,
  };
}

/**
 * One durable job with named steps, a short sleep and a human approval wait.
 * Every step is idempotent: its saved result is reused on replay, and writes
 * use ON CONFLICT ... DO NOTHING / fixed primary keys.
 */
export class SalesReportWorkflow extends WorkflowEntrypoint<Env, ReportParams> {
  async run(event: Readonly<WorkflowEvent<ReportParams>>, step: WorkflowStep): Promise<unknown> {
    const params = event.payload;
    const ctx = tenant(params);

    // Step 1: read a year of order lines in deterministic pages. Read-only and
    // deterministic, so retrying it returns the same count.
    const lines = await step.do("read_orders", async () => {
      let total = 0;
      for (let offset = 0; offset < 1000; offset += 200) {
        const rows = await query<{ n: number }>(
          this.env,
          `SELECT COUNT(*)::int AS n FROM (
             SELECT o.order_id FROM orders o
             JOIN order_items oi ON oi.org_id=o.org_id AND oi.order_id=o.order_id
             WHERE o.org_id=$1 AND o.order_date >= CURRENT_DATE - INTERVAL '1 year'
             ORDER BY o.order_id, oi.line_no LIMIT 200 OFFSET $2
           ) t`,
          [params.orgId, offset],
          ctx
        );
        total += rows[0]?.n ?? 0;
      }
      return total;
    });

    // Step 2: compute the three summaries with fixed, tenant-scoped SQL.
    const summary = await step.do("compute_totals", async (): Promise<ReportSummary> => {
      const monthly = await query<{ month: string; revenue: string }>(
        this.env,
        `SELECT to_char(o.order_date,'YYYY-MM') AS month, ROUND(SUM(oi.quantity*oi.unit_price),2)::text AS revenue
         FROM orders o JOIN order_items oi ON oi.org_id=o.org_id AND oi.order_id=o.order_id
         WHERE o.org_id=$1 AND o.order_date >= CURRENT_DATE - INTERVAL '1 year'
         GROUP BY 1 ORDER BY 1`,
        [params.orgId],
        ctx
      );
      const products = await query<{ product: string; revenue: string }>(
        this.env,
        `SELECT p.name AS product, ROUND(SUM(oi.quantity*oi.unit_price),2)::text AS revenue
         FROM order_items oi JOIN products p ON p.org_id=oi.org_id AND p.product_id=oi.product_id
         WHERE oi.org_id=$1 GROUP BY 1 ORDER BY revenue DESC LIMIT 10`,
        [params.orgId],
        ctx
      );
      const customers = await query<{ customer: string; revenue: string }>(
        this.env,
        `SELECT c.name AS customer, ROUND(SUM(oi.quantity*oi.unit_price),2)::text AS revenue
         FROM orders o
         JOIN customers c ON c.org_id=o.org_id AND c.customer_id=o.customer_id
         JOIN order_items oi ON oi.org_id=o.org_id AND oi.order_id=o.order_id
         WHERE o.org_id=$1 GROUP BY 1 ORDER BY revenue DESC LIMIT 10`,
        [params.orgId],
        ctx
      );
      return { monthly, products, customers, orderLines: lines };
    });

    // A short sleep keeps CPU at zero while showing a visible pause in status.
    await step.sleep("settle", "2 seconds");

    // Step 3: save the finished report. ON CONFLICT makes a retry harmless.
    await step.do("save_report", async () => {
      await query(
        this.env,
        `INSERT INTO reports (org_id, report_id, run_id, started_by, status, summary)
         VALUES ($1,$2,$3,$4,'awaiting_approval',$5::jsonb)
         ON CONFLICT (org_id, report_id) DO UPDATE SET summary=EXCLUDED.summary,
           status=CASE WHEN reports.status='published' THEN reports.status ELSE 'awaiting_approval' END,
           updated_at=now()`,
        [params.orgId, params.reportId, params.runId, params.userId, JSON.stringify(summary)],
        ctx
      );
      return { saved: true };
    });

    // Step 4: wait for a manager's approval, up to 10 minutes (no CPU while waiting).
    const eventResult = await step.waitForEvent<{ approverUserId: string; decision: string }>(
      "wait_approval",
      { type: "report-approved", timeout: "10 minutes" }
    );
    const approverUserId = eventResult.payload?.approverUserId;

    // Step 5: re-check authority right before publishing, in the database.
    return step.do("publish", async () => {
      if (approverUserId) {
        const approver = await this.env.AUTH_DB.prepare(
          "SELECT m.role FROM member m WHERE m.userId = ? AND m.organizationId = ?"
        )
          .bind(approverUserId, params.orgId)
          .first<{ role: string }>();
        const roles = (approver?.role ?? "").replace(/[\[\]"]/g, "").split(",");
        const isAdmin = roles.includes("admin") || roles.includes("owner");
        const starter = await this.env.AUTH_DB.prepare(
          "SELECT 1 FROM member WHERE userId = ? AND organizationId = ?"
        )
          .bind(params.userId, params.orgId)
          .first();
        if (!isAdmin || !starter) {
          await query(
            this.env,
            "UPDATE reports SET status='refused', reason='Approver lost admin role or starter is no longer a member.' WHERE org_id=$1 AND report_id=$2",
            [params.orgId, params.reportId],
            ctx
          );
          return { status: "refused", reason: "Approver lost admin role or starter is no longer a member." };
        }
      } else {
        await query(
          this.env,
          "UPDATE reports SET status='expired', reason='Approval timed out after 10 minutes.' WHERE org_id=$1 AND report_id=$2",
          [params.orgId, params.reportId],
          ctx
        );
        return { status: "expired", reason: "Approval timed out after 10 minutes." };
      }
      await query(
        this.env,
        "UPDATE reports SET status='published', approved_by=$3, updated_at=now() WHERE org_id=$1 AND report_id=$2",
        [params.orgId, params.reportId, approverUserId ?? null],
        ctx
      );
      return { status: "published", reportId: params.reportId };
    });
  }
}
