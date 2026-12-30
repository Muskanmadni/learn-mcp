import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { query } from "../src/db.js";
import { EMBEDDING_DIMENSIONS, testEmbed, vectorLiteral } from "../src/embed.js";
import { SIMILARITY_THRESHOLD, splitRules } from "../src/retrieval.js";
import type { TenantContext } from "../src/tenant.js";

function ctx(orgId: string): TenantContext {
  return {
    orgId,
    userId: `user-${orgId}`,
    role: "admin",
    tier: "shared",
    databaseBinding: "HYPERDRIVE",
    requestId: crypto.randomUUID(),
  };
}

describe("retrieval", () => {
  it("uses 1024 dimensions and one passage per numbered rule", () => {
    const vector = testEmbed(["hello world"])[0]!;
    expect(vector).toHaveLength(EMBEDDING_DIMENSIONS);
    const rules = splitRules("1. First rule.\n2. Second rule.\nnot a rule");
    expect(rules.map((rule) => rule.line)).toEqual([1, 2]);
    expect(rules[1]!.text).toBe("2. Second rule.");
    expect(SIMILARITY_THRESHOLD).toBeGreaterThan(0);
  });

  it("never returns another company's passage", async () => {
    const a = ctx(`org-a-${crypto.randomUUID()}`);
    const b = ctx(`org-b-${crypto.randomUUID()}`);
    for (const [tenant, content] of [
      [a, "1. Company A allows a 40 percent discount on all orders."],
      [b, "1. Company B forbids discounts on all orders."],
    ] as const) {
      await query(
        env,
        `INSERT INTO policy_documents (org_id, document_id, title) VALUES ($1,$2,$3)`,
        [tenant.orgId, "discounts", "Discounts"],
        tenant
      );
      const vector = testEmbed([content])[0]!;
      await query(
        env,
        `INSERT INTO policy_passages (org_id, document_id, line, content, embedding) VALUES ($1,$2,$3,$4,$5::vector)`,
        [tenant.orgId, "discounts", 1, content, vectorLiteral(vector)],
        tenant
      );
    }

    const questionVector = testEmbed(["Does company A allow a 40 percent discount?"])[0]!;
    const rows = await query<{ org_id: string; content: string; similarity: number }>(
      env,
      `SELECT org_id, content, 1 - (embedding <=> $1::vector) AS similarity
       FROM policy_passages ORDER BY embedding <=> $1::vector LIMIT 3`,
      [vectorLiteral(questionVector)],
      a
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => row.org_id === a.orgId)).toBe(true);
    expect(rows.some((row) => row.content.includes("Company B"))).toBe(false);
  });
});
