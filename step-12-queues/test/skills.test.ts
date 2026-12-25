import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { query } from "../src/db.js";
import { buildSkills } from "../src/skills.js";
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

async function setPlaybook(tenant: TenantContext, terms: string) {
  await query(
    env,
    `INSERT INTO company_settings (org_id, sales_target, product_terms, signoff_steps)
     VALUES ($1, 10000, $2, 'Manager signs off') ON CONFLICT (org_id) DO UPDATE
     SET product_terms=EXCLUDED.product_terms`,
    [tenant.orgId, terms],
    tenant
  );
}

describe("skills over MCP", () => {
  it("serves one shared skill plus the caller's own playbook", async () => {
    const a = ctx(`org-a-${crypto.randomUUID()}`);
    const b = ctx(`org-b-${crypto.randomUUID()}`);
    await setPlaybook(a, "TERMS-ALPHA");
    await setPlaybook(b, "TERMS-BETA");

    const builtA = await buildSkills(env, a);
    const builtB = await buildSkills(env, b);
    expect(builtA.entries).toHaveLength(2);
    expect(builtA.entries.map((entry) => entry.frontmatter.name)).toEqual([
      "monthly-sales-review",
      "company-playbook",
    ]);

    const companyUriA = builtA.entries.find((entry) => entry.frontmatter.name === "company-playbook")!.uri;
    const companyUriB = builtB.entries.find((entry) => entry.frontmatter.name === "company-playbook")!.uri;
    expect(companyUriA).toBe(companyUriB);

    const docA = builtA.docs.get(companyUriA)!;
    const docB = builtB.docs.get(companyUriB)!;
    expect(docA).toContain("TERMS-ALPHA");
    expect(docA).not.toContain("TERMS-BETA");
    expect(docB).toContain("TERMS-BETA");
    expect(docB).not.toContain("TERMS-ALPHA");

    const sharedA = builtA.entries.find((entry) => entry.frontmatter.name === "monthly-sales-review")!;
    const sharedB = builtB.entries.find((entry) => entry.frontmatter.name === "monthly-sales-review")!;
    expect(builtA.docs.get(sharedA.uri)).toBe(builtB.docs.get(sharedB.uri));
    expect(builtA.docs.get(sharedA.uri)).not.toContain("TERMS-ALPHA");
  });

  it("changes the playbook digest when settings change", async () => {
    const tenant = ctx(`org-c-${crypto.randomUUID()}`);
    await setPlaybook(tenant, "FIRST-VERSION");
    const before = await buildSkills(env, tenant);
    const playbookBefore = before.entries.find((entry) => entry.frontmatter.name === "company-playbook")!;
    await setPlaybook(tenant, "SECOND-VERSION");
    const after = await buildSkills(env, tenant);
    const playbookAfter = after.entries.find((entry) => entry.frontmatter.name === "company-playbook")!;
    const digest = (entry: typeof playbookBefore) =>
      Array.isArray(entry.resources) ? entry.resources[0]!.digest : "";
    expect(digest(playbookAfter)).not.toBe(digest(playbookBefore));
  });
});
