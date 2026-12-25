import {
  createExecutionContext,
  createMessageBatch,
  env,
  getQueueResult,
  waitOnExecutionContext,
} from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import worker from "../src/index.js";
import { query } from "../src/db.js";
import { CSV_HEADER, CsvError, parseCsv } from "../src/import-csv.js";
import { tenantFromEnvelope } from "../src/import-authority.js";
import type { ImportMessage } from "../src/import-queue.js";
import { ORDER_IMPORTS_DLQ, ORDER_IMPORTS_QUEUE } from "../src/queue-consumer.js";
import type { TenantContext } from "../src/tenant.js";
import { authSchemaSql } from "./auth-schema.js";

const ORG = "demo-org";
const EMAIL = "ali@karachifoods.example";
const PRODUCT = "Widget A";

function ctx(userId: string): TenantContext {
  return {
    orgId: ORG,
    userId,
    role: "admin",
    tier: "shared",
    databaseBinding: "HYPERDRIVE",
    requestId: crypto.randomUUID(),
  };
}

function newImportId(): string {
  return `IMP-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
}

async function createImport(importId: string, userId: string, totalRows: number, batchesTotal: number) {
  await query(
    env,
    `INSERT INTO imports (org_id, import_id, started_by, status, total_rows, batches_total)
     VALUES ($1, $2, $3, 'queued', $4, $5)`,
    [ORG, importId, userId, totalRows, batchesTotal],
    ctx(userId)
  );
}

function makeMessage(
  importId: string,
  userId: string,
  batchIndex: number,
  rows: ImportMessage["rows"]
): ImportMessage {
  return {
    importId,
    batchIndex,
    tenant: { orgId: ORG, userId, requestId: crypto.randomUUID() },
    rows,
  };
}

function csvRows(csv: string): ImportMessage["rows"] {
  const parsed = parseCsv(csv);
  return parsed.rows.map((row) => ({
    rowNo: row.rowNo,
    orderId: row.cells[0]!,
    customerEmail: row.cells[1]!,
    orderDate: row.cells[2]!,
    productName: row.cells[3]!,
    quantity: row.cells[4]!,
    unitPrice: row.cells[5]!,
  }));
}

async function deliver(queueName: string, message: unknown): Promise<{ explicitAcks: string[]; retryMessages: { msgId: string }[] }> {
  const batch = createMessageBatch(queueName, [
    { id: `msg-${crypto.randomUUID()}`, timestamp: new Date(), attempts: 1, body: message },
  ]);
  const execution = createExecutionContext();
  await worker.queue(batch, env, execution);
  await waitOnExecutionContext(execution);
  return getQueueResult(batch, execution);
}

let adminId: string;

beforeAll(async () => {
  for (const statement of authSchemaSql.split(";").map((s) => s.trim()).filter(Boolean)) {
    await env.AUTH_DB.prepare(statement).run();
  }
  adminId = `admin-${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  await env.AUTH_DB.batch([
    env.AUTH_DB.prepare(
      "INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)"
    ).bind(adminId, "Import Admin", `import-admin-${adminId}@example.test`, now, now),
    env.AUTH_DB.prepare(
      "INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)"
    ).bind(crypto.randomUUID(), ORG, adminId, JSON.stringify(["admin"]), now),
  ]);
  // Control-plane registration for the dedicated company (step 7).
  await query(
    env,
    "INSERT INTO tenants (org_id, tier, database_binding) VALUES ('ent-org','enterprise','HYPERDRIVE_ENTERPRISE') ON CONFLICT (org_id) DO NOTHING",
    [],
    ctx(adminId)
  );
});

describe("CSV parsing", () => {
  it("validates the header and reads quoted cells", () => {
    const csv = `${CSV_HEADER.join(",")}\r\n"ORD-1",${EMAIL},2026-03-08,"Widget A",2,100.00\r\n`;
    const parsed = parseCsv(csv);
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.rows[0]?.cells).toEqual(["ORD-1", EMAIL, "2026-03-08", "Widget A", "2", "100.00"]);
  });

  it("rejects a missing column and an oversized file with a clear error", () => {
    expect(() => parseCsv("order_id,customer_email\nORD-1,a@b.com")).toThrow(CsvError);
    expect(() =>
      parseCsv(`${CSV_HEADER.join(",")}\n${Array.from({ length: 1001 }, () => "x,x,x,x,x,x").join("\n")}`)
    ).toThrow(/limit/);
  });
});

describe("order-import queue consumer", () => {
  it("writes valid rows, records bad rows with reasons, and is idempotent on redelivery", async () => {
    const importId = newImportId();
    const base = `ORD-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
    const rows = csvRows(
      [
        CSV_HEADER.join(","),
        `${base}-1,${EMAIL},2026-03-08,${PRODUCT},2,100.00`,
        `${base}-2,${EMAIL},2026-02-31,${PRODUCT},1,100.00`,
        `${base}-3,nobody@missing.example,2026-03-08,${PRODUCT},1,100.00`,
      ].join("\n")
    );
    await createImport(importId, adminId, rows.length, 1);
    const message = makeMessage(importId, adminId, 0, rows);

    const first = await deliver(ORDER_IMPORTS_QUEUE, message);
    expect(first.explicitAcks).toHaveLength(1);
    expect(first.retryMessages).toHaveLength(0);

    const status = await query<{ status: string; rows_done: number; rows_failed: number; batches_done: number }>(
      env,
      "SELECT status, rows_done, rows_failed, batches_done FROM imports WHERE org_id=$1 AND import_id=$2",
      [ORG, importId],
      ctx(adminId)
    );
    expect(status[0]).toMatchObject({
      status: "completed_with_errors",
      rows_done: 1,
      rows_failed: 2,
      batches_done: 1,
    });
    const errors = await query<{ row_no: number; error: string }>(
      env,
      "SELECT row_no, error FROM import_rows WHERE org_id=$1 AND import_id=$2 AND status='failed' ORDER BY row_no",
      [ORG, importId],
      ctx(adminId)
    );
    expect(errors[0]?.error).toContain("order_date");
    expect(errors[1]?.error).toContain("customer_email");

    // Simulate at-least-once delivery of the exact same batch.
    await deliver(ORDER_IMPORTS_QUEUE, message);
    const count = await query<{ n: number }>(
      env,
      "SELECT COUNT(*)::int AS n FROM order_items WHERE org_id=$1 AND order_id LIKE $2",
      [ORG, `${base}-%`],
      ctx(adminId)
    );
    expect(count[0]!.n).toBe(1);
    const rowsAfter = await query<{ n: number }>(
      env,
      "SELECT COUNT(*)::int AS n FROM import_rows WHERE org_id=$1 AND import_id=$2",
      [ORG, importId],
      ctx(adminId)
    );
    expect(rowsAfter[0]!.n).toBe(3);
  });

  it("refuses remaining batches when the user is removed mid-import", async () => {
    const userId = `removed-${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    await env.AUTH_DB.batch([
      env.AUTH_DB.prepare(
        "INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)"
      ).bind(userId, "Soon Removed", `removed-${userId}@example.test`, now, now),
      env.AUTH_DB.prepare(
        "INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)"
      ).bind(crypto.randomUUID(), ORG, userId, JSON.stringify(["admin"]), now),
    ]);

    const importId = newImportId();
    const firstOrder = `ORD-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
    const secondOrder = `ORD-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
    const firstRows = csvRows(`${CSV_HEADER.join(",")}\n${firstOrder},${EMAIL},2026-03-08,${PRODUCT},1,100.00`);
    const secondRows = csvRows(`${CSV_HEADER.join(",")}\n${secondOrder},${EMAIL},2026-03-08,${PRODUCT},1,100.00`);
    // Row numbers are unique across the whole CSV, as bulk_import_orders assigns them.
    secondRows[0]!.rowNo = 2;
    await createImport(importId, userId, 2, 2);
    await deliver(ORDER_IMPORTS_QUEUE, makeMessage(importId, userId, 0, firstRows));

    // User is removed while batch 1 is still in the queue.
    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId=?").bind(userId).run();
    const result = await deliver(ORDER_IMPORTS_QUEUE, makeMessage(importId, userId, 1, secondRows));
    expect(result.explicitAcks).toHaveLength(1);
    expect(result.retryMessages).toHaveLength(0);

    const imp = await query<{ status: string; reason: string | null; rows_done: number; rows_failed: number }>(
      env,
      "SELECT status, reason, rows_done, rows_failed FROM imports WHERE org_id=$1 AND import_id=$2",
      [ORG, importId],
      ctx(adminId)
    );
    expect(imp[0]?.status).toBe("refused");
    expect(imp[0]?.reason).toContain("Membership");
    expect(imp[0]?.rows_done).toBe(1);
    expect(imp[0]?.rows_failed).toBe(1);

    const second = await query<{ n: number }>(
      env,
      "SELECT COUNT(*)::int AS n FROM orders WHERE org_id=$1 AND order_id=$2",
      [ORG, secondOrder],
      ctx(adminId)
    );
    expect(second[0]!.n).toBe(0);
  });

  it("refuses a demoted admin mid-import", async () => {
    const userId = `demoted-${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    await env.AUTH_DB.batch([
      env.AUTH_DB.prepare(
        "INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)"
      ).bind(userId, "Demoted", `demoted-${userId}@example.test`, now, now),
      env.AUTH_DB.prepare(
        "INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)"
      ).bind(crypto.randomUUID(), ORG, userId, JSON.stringify(["admin"]), now),
    ]);
    const importId = newImportId();
    const orderId = `ORD-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
    const rows = csvRows(`${CSV_HEADER.join(",")}\n${orderId},${EMAIL},2026-03-08,${PRODUCT},1,100.00`);
    await createImport(importId, userId, 1, 1);
    await env.AUTH_DB.prepare("UPDATE member SET role='member' WHERE userId=?").bind(userId).run();

    await deliver(ORDER_IMPORTS_QUEUE, makeMessage(importId, userId, 0, rows));
    const imp = await query<{ status: string; reason: string | null }>(
      env,
      "SELECT status, reason FROM imports WHERE org_id=$1 AND import_id=$2",
      [ORG, importId],
      ctx(adminId)
    );
    expect(imp[0]?.status).toBe("refused");
    expect(imp[0]?.reason).toContain("demoted");
    const written = await query<{ n: number }>(
      env,
      "SELECT COUNT(*)::int AS n FROM orders WHERE org_id=$1 AND order_id=$2",
      [ORG, orderId],
      ctx(adminId)
    );
    expect(written[0]!.n).toBe(0);
  });

  it("cannot import into another company's import id", async () => {
    const foreignId = newImportId();
    const orderId = `ORD-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
    const rows = csvRows(`${CSV_HEADER.join(",")}\n${orderId},${EMAIL},2026-03-08,${PRODUCT},1,100.00`);
    const message = makeMessage(foreignId, adminId, 0, rows);

    // Import header does not exist for demo-org -> permanent refusal, acked.
    const result = await deliver(ORDER_IMPORTS_QUEUE, message);
    expect(result.explicitAcks).toHaveLength(1);
    const written = await query<{ n: number }>(
      env,
      "SELECT COUNT(*)::int AS n FROM orders WHERE org_id=$1 AND order_id=$2",
      [ORG, orderId],
      ctx(adminId)
    );
    expect(written[0]!.n).toBe(0);

    // Enterprise tier comes from the control-plane tenants table, never the CSV.
    const enterprise = await tenantFromEnvelope(
      env,
      { orgId: "ent-org", userId: adminId, requestId: "r1" },
      "admin"
    );
    expect(enterprise.databaseBinding).toBe("HYPERDRIVE_ENTERPRISE");
    expect(enterprise.tier).toBe("enterprise");
  });

  it("dead-letter consumer marks failed rows so the import finishes", async () => {
    const importId = newImportId();
    const orderId = `ORD-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
    const rows = csvRows(`${CSV_HEADER.join(",")}\n${orderId},${EMAIL},2026-03-08,${PRODUCT},1,100.00`);
    await createImport(importId, adminId, 1, 1);

    const result = await deliver(ORDER_IMPORTS_DLQ, makeMessage(importId, adminId, 0, rows));
    expect(result.explicitAcks).toHaveLength(1);
    const imp = await query<{ status: string; rows_failed: number; batches_done: number }>(
      env,
      "SELECT status, rows_failed, batches_done FROM imports WHERE org_id=$1 AND import_id=$2",
      [ORG, importId],
      ctx(adminId)
    );
    expect(imp[0]).toMatchObject({ status: "completed_with_errors", rows_failed: 1, batches_done: 1 });
    const failure = await query<{ error: string }>(
      env,
      "SELECT error FROM import_rows WHERE org_id=$1 AND import_id=$2",
      [ORG, importId],
      ctx(adminId)
    );
    expect(failure[0]?.error).toContain("dead-letter queue");
  });

  it("acks malformed messages instead of retrying them forever", async () => {
    const result = await deliver(ORDER_IMPORTS_QUEUE, { not: "an import message" });
    expect(result.explicitAcks).toHaveLength(1);
    expect(result.retryMessages).toHaveLength(0);
  });
});
