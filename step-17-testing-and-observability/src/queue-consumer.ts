import type { Client } from "pg";
import { checkImportAuthority, tenantFromEnvelope } from "./import-authority.js";
import { rowFromCells } from "./import-csv.js";
import { forTenant } from "./db.js";
import { logStructured } from "./observability.js";
import type { ImportMessage } from "./import-queue.js";
import type { TenantContext } from "./tenant.js";

export const ORDER_IMPORTS_QUEUE = "learn-mcp-step-17-order-imports";
export const ORDER_IMPORTS_DLQ = "learn-mcp-step-17-order-imports-dlq";

const DLQ_REASON = "Message exhausted queue retries and was moved to the dead-letter queue.";

/** A permanent problem: acknowledge the message so it never retries forever. */
export class PermanentImportError extends Error {}

function shortError(message: string): string {
  return message.slice(0, 400);
}

async function updateImportProgress(
  client: Client,
  orgId: string,
  importId: string,
  forceRefused?: string
): Promise<void> {
  const counts = await client.query<{
    rows_done: number;
    rows_failed: number;
    batches_done: number;
    batches_total: number;
    status: string;
  }>(
    `SELECT
       (SELECT COUNT(*)::int FROM import_rows WHERE org_id=$1 AND import_id=$2 AND status='done') AS rows_done,
       (SELECT COUNT(*)::int FROM import_rows WHERE org_id=$1 AND import_id=$2 AND status='failed') AS rows_failed,
       (SELECT COUNT(*)::int FROM import_batches WHERE org_id=$1 AND import_id=$2) AS batches_done,
       batches_total, status
     FROM imports WHERE org_id=$1 AND import_id=$2`,
    [orgId, importId]
  );
  const row = counts.rows[0];
  if (!row) return;

  let status = "running";
  if (forceRefused || row.status === "refused") {
    status = "refused";
  } else if (row.batches_total > 0 && row.batches_done >= row.batches_total) {
    status = row.rows_failed > 0 ? "completed_with_errors" : "completed";
  }
  await client.query(
    `UPDATE imports
     SET rows_done=$3, rows_failed=$4, batches_done=$5, status=$6,
         reason = COALESCE($7, reason), updated_at=now()
     WHERE org_id=$1 AND import_id=$2`,
    [orgId, importId, row.rows_done, row.rows_failed, row.batches_done, status, forceRefused ?? null]
  );
}

async function markFailed(
  client: Client,
  orgId: string,
  importId: string,
  rowNo: number,
  error: string
): Promise<void> {
  await client.query(
    `INSERT INTO import_rows (org_id, import_id, row_no, status, error)
     VALUES ($1, $2, $3, 'failed', $4)
     ON CONFLICT (org_id, import_id, row_no)
     DO UPDATE SET status='failed', error=EXCLUDED.error, order_id=NULL, updated_at=now()
     WHERE import_rows.status <> 'done'`,
    [orgId, importId, rowNo, shortError(error)]
  );
}

async function markBatchDone(
  client: Client,
  orgId: string,
  importId: string,
  batchIndex: number,
  state: "done" | "dead_letter" = "done"
): Promise<void> {
  await client.query(
    `INSERT INTO import_batches (org_id, import_id, batch_index, state)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (org_id, import_id, batch_index) DO NOTHING`,
    [orgId, importId, batchIndex, state]
  );
}

/**
 * Process one message in a single company-scoped Neon transaction.
 * (org_id, import_id, row_no) and (org_id, order_id, line_no) are the idempotency
 * keys, so an at-least-once redelivery never creates a duplicate order.
 */
export async function processImportMessage(env: Env, message: ImportMessage): Promise<void> {
  const { orgId, userId, requestId } = message.tenant;
  logStructured("queue.consumer", { queue: "order-imports", org: orgId, user: userId, requestId });
  const tenant = await tenantFromEnvelope(env, message.tenant);

  await forTenant(env, tenant, async (client) => {
    const imp = await client.query<{ started_by: string; status: string }>(
      "SELECT started_by, status FROM imports WHERE org_id=$1 AND import_id=$2",
      [orgId, message.importId]
    );
    const header = imp.rows[0];
    if (!header) {
      throw new PermanentImportError("Import not found in this company.");
    }
    if (header.started_by !== userId) {
      throw new PermanentImportError("Message user is not the user who started this import.");
    }

    // Authority re-check right before any consequential write.
    const authority = await checkImportAuthority(env, orgId, userId);
    if (!authority.allowed || header.status === "refused") {
      const reason = authority.reason ?? "Import refused by an administrator.";
      for (const row of message.rows) {
        await markFailed(client, orgId, message.importId, row.rowNo, reason);
      }
      await markBatchDone(client, orgId, message.importId, message.batchIndex);
      await updateImportProgress(client, orgId, message.importId, reason);
      return;
    }

    for (const row of message.rows) {
      let parsed: ReturnType<typeof rowFromCells>;
      try {
        parsed = rowFromCells(row);
      } catch (error) {
        const issues = (error as { issues?: { path: (string | number)[]; message: string }[] }).issues;
        const detail = issues?.length
          ? issues.map((issue) => `${issue.path.join(".") || "row"}: ${issue.message}`).join("; ")
          : "Invalid row.";
        await markFailed(client, orgId, message.importId, row.rowNo, detail);
        continue;
      }

      // Reject dates like 2026-02-31 that Date.parse would silently roll over.
      const parsedDate = new Date(`${parsed.orderDate}T00:00:00Z`);
      if (Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== parsed.orderDate) {
        await markFailed(client, orgId, message.importId, row.rowNo, "order_date: use a real ISO date (YYYY-MM-DD).");
        continue;
      }

      const customer = await client.query<{ customer_id: string }>(
        "SELECT customer_id FROM customers WHERE org_id=$1 AND lower(email)=lower($2)",
        [orgId, parsed.customerEmail]
      );
      if (customer.rowCount === 0) {
        await markFailed(client, orgId, message.importId, row.rowNo, "customer_email: no such customer in your company.");
        continue;
      }

      const product = await client.query<{ product_id: string }>(
        "SELECT product_id FROM products WHERE org_id=$1 AND lower(name)=lower($2)",
        [orgId, parsed.productName]
      );
      if (product.rowCount === 0) {
        await markFailed(client, orgId, message.importId, row.rowNo, "product_name: no such product in your company.");
        continue;
      }

      // RLS is forced on every business table and app.tenant_id was set by forTenant.
      await client.query(
        `INSERT INTO orders (org_id, order_id, customer_id, order_date)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (org_id, order_id) DO NOTHING`,
        [orgId, parsed.orderId, customer.rows[0]!.customer_id, parsed.orderDate]
      );
      await client.query(
        `INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (org_id, order_id, line_no) DO NOTHING`,
        [orgId, parsed.orderId, row.rowNo, product.rows[0]!.product_id, parsed.quantity, parsed.unitPrice]
      );
      await client.query(
        `INSERT INTO import_rows (org_id, import_id, row_no, status, order_id)
         VALUES ($1, $2, $3, 'done', $4)
         ON CONFLICT (org_id, import_id, row_no)
         DO UPDATE SET status='done', order_id=EXCLUDED.order_id, error=NULL, updated_at=now()
         WHERE import_rows.status <> 'done'`,
        [orgId, message.importId, row.rowNo, parsed.orderId]
      );
    }

    await markBatchDone(client, orgId, message.importId, message.batchIndex);
    await updateImportProgress(client, orgId, message.importId);
    void requestId; // carried for log correlation with the originating request
  });
}

/**
 * A DLQ with no consumer keeps messages for four days and then deletes them, so
 * consume it and mark those rows failed with a reason the user can see.
 */
export async function handleDeadLetterMessage(env: Env, message: ImportMessage): Promise<void> {
  const { orgId, userId } = message.tenant;
  const tenant = await tenantFromEnvelope(env, message.tenant);
  const authority = await checkImportAuthority(env, orgId, userId);
  const reason = authority.allowed ? DLQ_REASON : `${DLQ_REASON} ${authority.reason}`;

  await forTenant(env, tenant, async (client) => {
    for (const row of message.rows) {
      await markFailed(client, orgId, message.importId, row.rowNo, reason);
    }
    await markBatchDone(client, orgId, message.importId, message.batchIndex, "dead_letter");
    await updateImportProgress(client, orgId, message.importId, authority.allowed ? undefined : authority.reason);
  });
}
