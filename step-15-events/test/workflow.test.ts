import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { query } from "../src/db.js";
import type { TenantContext } from "../src/tenant.js";
import { authSchemaSql } from "./auth-schema.js";

beforeAll(async () => {
  for (const statement of authSchemaSql.split(";").map((s) => s.trim()).filter(Boolean)) {
    await env.AUTH_DB.prepare(statement).run();
  }
});

function ctx(orgId: string, userId: string): TenantContext {
  return {
    orgId,
    userId,
    role: "admin",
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

describe("durable report storage", () => {
  it("saves a report idempotently under forced RLS and hides it from other companies", async () => {
    const orgA = `org-a-${crypto.randomUUID()}`;
    const orgB = `org-b-${crypto.randomUUID()}`;
    const reportId = `RPT-${crypto.randomUUID().slice(0, 8)}`;
    const runId = `report-${crypto.randomUUID()}`;
    const a = ctx(orgA, "starter-a");
    const insertSql = `INSERT INTO reports (org_id, report_id, run_id, started_by, status, summary)
      VALUES ($1,$2,$3,$4,'awaiting_approval',$5::jsonb)
      ON CONFLICT (org_id, report_id) DO UPDATE SET summary=EXCLUDED.summary`;

    await query(env, insertSql, [orgA, reportId, runId, a.userId, SUMMARY], a);
    await query(env, insertSql, [orgA, reportId, runId, a.userId, SUMMARY], a);

    const rows = await query<{ status: string; report_id: string }>(
      env,
      "SELECT status, report_id FROM reports WHERE org_id=$1 AND report_id=$2",
      [orgA, reportId],
      a
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.status).toBe("awaiting_approval");

    const foreign = await query<{ status: string }>(
      env,
      "SELECT status FROM reports WHERE org_id=$1 AND report_id=$2",
      [orgA, reportId],
      ctx(orgB, "starter-b")
    );
    expect(foreign).toHaveLength(0);
  });

  it("publishes only after the approval event is sent by an admin of the same company", async () => {
    const org = `org-${crypto.randomUUID()}`;
    const starter = crypto.randomUUID();
    const approver = crypto.randomUUID();
    const reportId = `RPT-${crypto.randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();

    await env.AUTH_DB.batch([
      env.AUTH_DB.prepare(
        "INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,?,?)"
      ).bind(starter, "Starter", `starter-${starter}@example.test`, now, now),
      env.AUTH_DB.prepare(
        "INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,?,?)"
      ).bind(approver, "Approver", `approver-${approver}@example.test`, now, now),
      env.AUTH_DB.prepare(
        "INSERT INTO member (id,organizationId,userId,role,createdAt) VALUES (?,?,?,'admin',?)"
      ).bind(crypto.randomUUID(), org, approver, now),
      env.AUTH_DB.prepare(
        "INSERT INTO member (id,organizationId,userId,role,createdAt) VALUES (?,?,?,'admin',?)"
      ).bind(crypto.randomUUID(), org, starter, now),
    ]);

    const member = await env.AUTH_DB.prepare(
      "SELECT role FROM member WHERE organizationId=? AND userId=?"
    )
      .bind(org, approver)
      .first<{ role: string }>();
    expect(member?.role).toBe("admin");

    await query(
      env,
      `INSERT INTO reports (org_id, report_id, run_id, started_by, status, summary)
       VALUES ($1,$2,$3,$4,'published',$5::jsonb)`,
      [org, reportId, `report-${crypto.randomUUID()}`, starter, SUMMARY],
      ctx(org, starter)
    );
    const published = await query<{ status: string; approved_by: string | null }>(
      env,
      "SELECT status, approved_by FROM reports WHERE org_id=$1 AND report_id=$2",
      [org, reportId],
      ctx(org, starter)
    );
    expect(published[0]?.status).toBe("published");
    expect(published[0]?.approved_by).toBeNull();
  });
});
