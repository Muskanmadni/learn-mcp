import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { query } from "../src/db.js";
import { findReport } from "../src/reports.js";
import { canManageReport, cancelReportTask, findReportByRef } from "../src/report-cancel.js";
import { TASKS_EXTENSION, handleTasksRpc } from "../src/task-protocol.js";
import type { TenantContext } from "../src/tenant.js";
import { authSchemaSql } from "./auth-schema.js";

function ctx(orgId: string, userId: string, role = "admin"): TenantContext {
  return {
    orgId,
    userId,
    role,
    tier: "shared",
    databaseBinding: "HYPERDRIVE",
    requestId: crypto.randomUUID(),
  };
}

const SUMMARY = JSON.stringify({
  monthly: [{ month: "2026-01", revenue: "100.00" }],
  products: [],
  customers: [],
  orderLines: 1,
});

interface FakeInstance {
  status: () => Promise<{ status: string }>;
  terminate: () => Promise<void>;
  sendEvent: (event: unknown) => Promise<void>;
  terminated: boolean;
  events: unknown[];
}

function fakeEnv(instances: Map<string, FakeInstance>): Env {
  const get = (id: string) => {
    let instance = instances.get(id);
    if (!instance) {
      instance = {
        status: async () => ({ status: "waiting" }),
        terminate: async () => {
          instance!.terminated = true;
        },
        sendEvent: async (event: unknown) => {
          instance!.events.push(event);
        },
        terminated: false,
        events: [],
      };
      instances.set(id, instance);
    }
    return instance;
  };
  return {
    ...env,
    SALES_REPORT: {
      get: (id: string) => Promise.resolve(get(id)),
      create: (opts: { id: string }) => Promise.resolve({ id: opts.id }),
    },
  } as unknown as Env;
}

async function rpc(
  body: Record<string, unknown>,
  tenant: TenantContext,
  testEnv: Env,
  passthrough = async () => Response.json({ jsonrpc: "2.0", id: 1, result: { capabilities: {} } })
) {
  const request = new Request("https://example.test/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, ...body }),
  });
  return handleTasksRpc(request, await request.text(), tenant, testEnv, passthrough);
}

async function insertReport(orgId: string, startedBy: string): Promise<string> {
  const runId = `report-${crypto.randomUUID()}`;
  await query(
    env,
    `INSERT INTO reports (org_id, report_id, run_id, started_by, status, summary)
     VALUES ($1,$2,$3,$4,'awaiting_approval',$5::jsonb)`,
    [orgId, `RPT-${crypto.randomUUID().slice(0, 8)}`, runId, startedBy, SUMMARY],
    ctx(orgId, startedBy)
  );
  return runId;
}

async function insertMember(orgId: string, userId: string, role = "admin") {
  const now = new Date().toISOString();
  await env.AUTH_DB.batch([
    env.AUTH_DB.prepare(
      "INSERT OR IGNORE INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,?,?)"
    ).bind(userId, "Test", `${userId}@example.test`, now, now),
    env.AUTH_DB.prepare(
      "INSERT INTO member (id,organizationId,userId,role,createdAt) VALUES (?,?,?,?,?)"
    ).bind(crypto.randomUUID(), orgId, userId, role, now),
  ]);
}

beforeAll(async () => {
  for (const statement of authSchemaSql.split(";").map((s) => s.trim()).filter(Boolean)) {
    await env.AUTH_DB.prepare(statement).run();
  }
});

describe("MCP Tasks extension", () => {
  it("advertises the Tasks extension in server/discover", async () => {
    const testEnv = fakeEnv(new Map());
    const response = await rpc({ method: "server/discover" }, ctx("org-x", "u-x"), testEnv);
    const body = (await response!.json()) as { result: { capabilities: { extensions: Record<string, unknown> } } };
    expect(body.result.capabilities.extensions[TASKS_EXTENSION]).toEqual({});
  });

  it("refuses a task ID from another company in tasks/get and tasks/cancel", async () => {
    const orgA = `org-a-${crypto.randomUUID()}`;
    const orgB = `org-b-${crypto.randomUUID()}`;
    const owner = crypto.randomUUID();
    const instances = new Map<string, FakeInstance>();
    const testEnv = fakeEnv(instances);
    const runId = await insertReport(orgA, owner);

    const getResponse = await rpc(
      { method: "tasks/get", params: { taskId: runId } },
      ctx(orgB, "stranger"),
      testEnv
    );
    const getBody = (await getResponse!.json()) as { error?: { message: string } };
    expect(getBody.error?.message).toBe("Unknown task.");

    const cancelResponse = await rpc(
      { method: "tasks/cancel", params: { taskId: runId } },
      ctx(orgB, "stranger"),
      testEnv
    );
    const cancelBody = (await cancelResponse!.json()) as { error?: { message: string } };
    expect(cancelBody.error?.message).toBe("Unknown task.");
    expect(instances.get(runId)?.terminated).toBeUndefined();
  });

  it("cancelling a task terminates its Workflow run", async () => {
    const org = `org-${crypto.randomUUID()}`;
    const starter = crypto.randomUUID();
    const instances = new Map<string, FakeInstance>();
    const testEnv = fakeEnv(instances);
    const runId = await insertReport(org, starter);

    const response = await rpc(
      { method: "tasks/cancel", params: { taskId: runId } },
      ctx(org, starter),
      testEnv
    );
    const body = (await response!.json()) as { result: { status: string } };
    expect(body.result.status).toBe("cancelled");
    expect(instances.get(runId)?.terminated).toBe(true);
    const row = await findReport(testEnv, ctx(org, starter), runId, false);
    expect(row?.status).toBe("cancelled");
  });

  it("cancels a waiting task when the starter was removed from the company", async () => {
    const org = `org-${crypto.randomUUID()}`;
    const starter = crypto.randomUUID();
    const instances = new Map<string, FakeInstance>();
    const testEnv = fakeEnv(instances);
    const runId = await insertReport(org, starter);
    await insertMember(org, "another-admin");

    const response = await rpc(
      {
        method: "tasks/update",
        params: { taskId: runId, inputResponses: { confirm: { confirm: "yes" } } },
      },
      ctx(org, "another-admin"),
      testEnv
    );
    expect(response!.status).toBe(200);
    expect(instances.get(runId)?.terminated).toBe(true);
    expect(instances.get(runId)?.events).toHaveLength(0);
    const row = await findReport(testEnv, ctx(org, "another-admin"), runId, false);
    expect(row?.status).toBe("cancelled");
    expect(row?.reason).toContain("no longer a member");
  });

  it("returns input_required with the elicitation form while waiting", async () => {
    const org = `org-${crypto.randomUUID()}`;
    const starter = crypto.randomUUID();
    const testEnv = fakeEnv(new Map());
    const runId = await insertReport(org, starter);
    await env.SETTINGS.put(`org:${org}:task:${runId}:input-request`, JSON.stringify({
      kind: "elicitation/create",
      method: "elicitation/create",
      params: {
        mode: "form",
        message: "Confirm this report?",
        requestedSchema: { type: "object", properties: { confirm: { type: "string", title: "Confirm" } }, required: ["confirm"] },
      },
    }));

    const response = await rpc(
      { method: "tasks/get", params: { taskId: runId } },
      ctx(org, starter),
      testEnv
    );
    const body = (await response!.json()) as {
      result: { status: string; inputRequests?: Record<string, unknown> };
    };
    expect(body.result.status).toBe("input_required");
    expect(body.result.inputRequests?.confirm).toBeDefined();
  });

  it("cancel_report refuses a foreign company and cancels by report ID for the owner", async () => {
    const orgA = `org-a-${crypto.randomUUID()}`;
    const orgB = `org-b-${crypto.randomUUID()}`;
    const starter = crypto.randomUUID();
    const instances = new Map<string, FakeInstance>();
    const testEnv = fakeEnv(instances);
    const reportId = `RPT-${crypto.randomUUID().slice(0, 8)}`;
    const runId = `report-${crypto.randomUUID()}`;
    await query(
      env,
      `INSERT INTO reports (org_id, report_id, run_id, started_by, status, summary)
       VALUES ($1,$2,$3,$4,'awaiting_approval',$5::jsonb)`,
      [orgA, reportId, runId, starter, SUMMARY],
      ctx(orgA, starter)
    );

    expect(await findReportByRef(testEnv, ctx(orgB, "stranger"), reportId)).toBeUndefined();
    expect(await findReportByRef(testEnv, ctx(orgA, "colleague"), reportId)).toBeDefined();
    const colleague = ctx(orgA, "colleague", "member");
    const own = (await findReportByRef(testEnv, ownCtx(orgA, starter), reportId))!;
    expect(await canManageReport(testEnv, colleague, own)).toBe(false);
    expect(await canManageReport(testEnv, ownCtx(orgA, starter), own)).toBe(true);

    await cancelReportTask(testEnv, ownCtx(orgA, starter), own, "Cancelled by the task owner.");
    expect(instances.get(runId)?.terminated).toBe(true);
    const row = await findReport(testEnv, ownCtx(orgA, starter), runId, false);
    expect(row?.status).toBe("cancelled");
  });
});

function ownCtx(orgId: string, userId: string): TenantContext {
  return ctx(orgId, userId, "owner");
}
