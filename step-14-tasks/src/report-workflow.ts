import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { query } from "./db.js";
import type { TenantContext } from "./tenant.js";
import { saveInputRequest, saveProgress } from "./task-store.js";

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

async function progress(env: Env, params: ReportParams, message: string): Promise<void> {
  await saveProgress(env, tenant(params), params.runId, message);
}

/**
 * One durable job with named steps, a short sleep and a human approval wait.
 * Every step is idempotent: its saved result is reused on replay, and writes
 * use ON CONFLICT ... DO NOTHING / fixed primary keys. Progress messages are
 * saved in KV, so tasks/get reports real stages to any Worker copy.
 */
export class SalesReportWorkflow extends WorkflowEntrypoint<Env, ReportParams> {
  async run(event: Readonly<WorkflowEvent<ReportParams>>, step: WorkflowStep): Promise<unknown> {
    const params = event.payload;
    const ctx = tenant(params);

    const lines = await step.do("read_orders", async () => {
      await progress(this.env, params, "Reading a year of orders in pages of 200");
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

    const summary = await step.do("compute_totals", async (): Promise<ReportSummary> => {
      await progress(this.env, params, "Computing monthly, product and customer totals");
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

    await step.sleep("settle", "2 seconds");

    await step.do("save_report", async () => {
      await progress(this.env, params, "Saving the report summary");
      await query(
        this.env,
        `INSERT INTO reports (org_id, report_id, run_id, started_by, status, summary)
         VALUES ($1,$2,$3,$4,'awaiting_approval',$5::jsonb)
         ON CONFLICT (org_id, report_id) DO UPDATE SET summary=EXCLUDED.summary,
           status=CASE WHEN reports.status IN ('published','cancelled') THEN reports.status ELSE 'awaiting_approval' END,
           updated_at=now()`,
        [params.orgId, params.reportId, params.runId, params.userId, JSON.stringify(summary)],
        ctx
      );
      return { saved: true };
    });

    // Step 14: expose the confirmation as an elicitation form on input_required.
    await step.do("request_confirmation", async () => {
      await progress(this.env, params, "Waiting for confirmation to publish the report");
      await saveInputRequest(this.env, ctx, params.runId, {
        kind: "elicitation/create",
        method: "elicitation/create",
        params: {
          mode: "form",
          message: `This report covers ${summary.orderLines} order lines from the last year. Confirm publishing it?`,
          requestedSchema: {
            type: "object",
            properties: { confirm: { type: "string", title: "Publish this report? (yes or no)" } },
            required: ["confirm"],
          },
        },
      });
      return { awaitingConfirmation: true };
    });

    const eventResult = await step.waitForEvent<{ approverUserId: string; decision: string }>(
      "wait_approval",
      { type: "report-approved", timeout: "10 minutes" }
    );
    const approverUserId = eventResult.payload?.approverUserId;

    return step.do("publish", async () => {
      const current = await query<{ status: string }>(
        this.env,
        "SELECT status FROM reports WHERE org_id=$1 AND report_id=$2",
        [params.orgId, params.reportId],
        ctx
      );
      if (current[0]?.status === "cancelled") {
        await progress(this.env, params, "Cancelled by the task owner");
        return { status: "cancelled" };
      }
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
            "UPDATE reports SET status='refused', reason='Approver lost admin role or starter is no longer a member.', updated_at=now() WHERE org_id=$1 AND report_id=$2",
            [params.orgId, params.reportId],
            ctx
          );
          await progress(this.env, params, "Refused: authority changed while waiting");
          return { status: "refused", reason: "Approver lost admin role or starter is no longer a member." };
        }
      } else {
        await query(
          this.env,
          "UPDATE reports SET status='expired', reason='Approval timed out after 10 minutes.', updated_at=now() WHERE org_id=$1 AND report_id=$2",
          [params.orgId, params.reportId],
          ctx
        );
        await progress(this.env, params, "Approval timed out");
        return { status: "expired", reason: "Approval timed out after 10 minutes." };
      }
      await query(
        this.env,
        "UPDATE reports SET status='published', approved_by=$3, updated_at=now() WHERE org_id=$1 AND report_id=$2",
        [params.orgId, params.reportId, approverUserId ?? null],
        ctx
      );
      await progress(this.env, params, "Report published");
      return { status: "published", reportId: params.reportId };
    });
  }
}
