import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { getBaseUrl } from "./auth.js";
import { query } from "./db.js";
import { tenantKey, type TenantContext } from "./tenant.js";

const settingsInput = z.object({
  currency: z.string().trim().length(3).describe("Three-letter currency code, e.g. USD or PKR."),
  fiscalYearStart: z.number().int().min(1).max(12).describe("Month number of the fiscal year start."),
  salesThreshold: z.number().min(0).max(100000000).describe("Threshold that marks a large sale."),
});
const memberEmail = z.object({
  email: z.string().trim().toLowerCase().email().max(200).describe("The person's email address."),
});
const inviteInput = memberEmail.extend({
  role: z.enum(["member", "admin"]).describe("Role to grant in your company."),
});

function forbidden(role: string) {
  return {
    isError: true as const,
    content: [
      {
        type: "text" as const,
        text: `403 Forbidden: your role is "${role}". Only an admin or owner of this company may do this.`,
      },
    ],
  };
}

/** Company lifecycle and settings. No tool accepts a company or user ID. */
export function registerCompanyTools(
  server: McpServer,
  env: Env,
  ctx: TenantContext
): void {
  server.registerTool(
    "list_my_companies",
    {
      title: "List My Companies",
      description:
        "List the companies you belong to and your role in each. A token speaks for one company: to work in another one, reconnect the connector and pick that company at sign-in.",
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const rows = await env.AUTH_DB.prepare(
        `SELECT o.id, o.name, o.slug, m.role FROM member m
         JOIN organization o ON o.id = m.organizationId
         WHERE m.userId = ? ORDER BY o.name`
      )
        .bind(ctx.userId)
        .all<{ id: string; name: string; slug: string; role: string }>();

      // Tier is control-plane data in the shared Neon tenants table.
      const ids = rows.results.map((row) => row.id);
      const tiers = ids.length
        ? await query<{ org_id: string; tier: string }>(
            env,
            "SELECT org_id, tier FROM tenants WHERE org_id = ANY($1::text[])",
            [ids]
          )
        : [];
      const tierByOrg = new Map(tiers.map((row) => [row.org_id, row.tier]));
      const companies = rows.results.map((row) => ({
        ...row,
        tier: tierByOrg.get(row.id) ?? "shared",
      }));

      const text = [
        `You belong to ${companies.length} company(ies). Current connection: ${ctx.orgId}.`,
        "Company | Your role | Tenant tier",
        ...companies.map(
          (row) =>
            `${row.name} (${row.slug}) | ${row.role} | ${row.tier}${row.id === ctx.orgId ? " [connected]" : ""}`
        ),
        "To work in another company, reconnect the connector and choose it when signing in.",
      ].join("\n");
      return {
        content: [{ type: "text" as const, text }],
        structuredContent: { companies, currentOrgId: ctx.orgId },
      };
    }
  );

  server.registerTool(
    "get_company_settings",
    {
      title: "Get Company Settings",
      description:
        "Read your company's currency, fiscal year start and sales threshold. Settings are cached under a company-scoped key, so one company can never see another's.",
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const key = tenantKey(ctx, "settings");
      const cached = await env.SETTINGS.get(key, "json");
      const describe = (value: Record<string, unknown>) =>
        `Currency: ${value.currency}; fiscal year starts in month ${value.fiscal_year_start}; sales threshold ${value.sales_threshold}.`;
      if (cached) {
        return {
          content: [
            {
              type: "text" as const,
              text: `Your company's settings (cached). ${describe(cached as Record<string, unknown>)}`,
            },
          ],
          structuredContent: { settings: cached },
        };
      }
      const rows = await query<{
        currency: string;
        fiscal_year_start: number;
        sales_threshold: string;
      }>(
        env,
        "SELECT currency, fiscal_year_start, sales_threshold::text FROM company_settings WHERE org_id=$1",
        [ctx.orgId],
        ctx
      );
      const settings = rows[0] ?? { currency: "USD", fiscal_year_start: 1, sales_threshold: "10000" };
      await env.SETTINGS.put(key, JSON.stringify(settings), { expirationTtl: 300 });
      return {
        content: [
          {
            type: "text" as const,
            text: `Your company's settings. ${describe(settings as Record<string, unknown>)}`,
          },
        ],
        structuredContent: { settings },
      };
    }
  );

  server.registerTool(
    "update_company_settings",
    {
      title: "Update Company Settings",
      description:
        "Admin only. Set your company's currency, fiscal year start and sales threshold. Use when an admin asks to change company settings; members are refused.",
      inputSchema: settingsInput,
      annotations: {
        title: "Update Company Settings",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ currency, fiscalYearStart, salesThreshold }) => {
      if (ctx.role !== "admin" && ctx.role !== "owner") return forbidden(ctx.role);
      await query(
        env,
        `INSERT INTO company_settings (org_id, currency, fiscal_year_start, sales_threshold)
         VALUES ($1,$2,$3,$4)
         ON CONFLICT (org_id) DO UPDATE SET currency=EXCLUDED.currency,
           fiscal_year_start=EXCLUDED.fiscal_year_start, sales_threshold=EXCLUDED.sales_threshold,
           updated_at=now()`,
        [ctx.orgId, currency, fiscalYearStart, salesThreshold],
        ctx
      );
      await env.SETTINGS.delete(tenantKey(ctx, "settings"));
      return {
        content: [{ type: "text" as const, text: `Updated settings for your company (${currency}, FY starts month ${fiscalYearStart}).` }],
        structuredContent: { currency, fiscalYearStart, salesThreshold },
      };
    }
  );

  server.registerTool(
    "invite_member",
    {
      title: "Invite a Member",
      description:
        "Admin only. Invite a person by email to join your company with the member or admin role. The invitation is scoped to your company; no company id is accepted.",
      inputSchema: inviteInput,
      annotations: {
        title: "Invite a Member",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ email, role }) => {
      if (ctx.role !== "admin" && ctx.role !== "owner") return forbidden(ctx.role);
      const now = new Date();
      const invitationId = crypto.randomUUID();
      await env.AUTH_DB.prepare(
        `INSERT INTO invitation (id, organizationId, email, role, status, expiresAt, createdAt, inviterId)
         VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)`
      )
        .bind(
          invitationId,
          ctx.orgId,
          email,
          role,
          new Date(now.getTime() + 7 * 24 * 3600 * 1000).toISOString(),
          now.toISOString(),
          ctx.userId
        )
        .run();
      const acceptUrl = `${getBaseUrl(env)}/accept-invitation?id=${encodeURIComponent(invitationId)}`;
      return {
        content: [
          {
            type: "text" as const,
            text: `Invited ${email} to your company as ${role}. They must sign in with that exact email and open this link to accept: ${acceptUrl}. The server sends no email.`,
          },
        ],
        structuredContent: { email, role, status: "pending", acceptUrl },
      };
    }
  );

  server.registerTool(
    "remove_member",
    {
      title: "Remove a Member",
      description:
        "Admin only. Remove a person from your company by email. The removal is checked against the database on their next call, even if their token is still valid.",
      inputSchema: memberEmail,
      annotations: {
        title: "Remove a Member",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ email }) => {
      if (ctx.role !== "admin" && ctx.role !== "owner") return forbidden(ctx.role);
      const member = await env.AUTH_DB.prepare(
        `SELECT m.id FROM member m JOIN user u ON u.id = m.userId
         WHERE m.organizationId = ? AND lower(u.email) = ?`
      )
        .bind(ctx.orgId, email)
        .first<{ id: string }>();
      if (!member) {
        return {
          isError: true as const,
          content: [{ type: "text" as const, text: "No such member in your company. What to do: check the email and try again." }],
        };
      }
      await env.AUTH_DB.prepare("DELETE FROM member WHERE id = ? AND organizationId = ?")
        .bind(member.id, ctx.orgId)
        .run();
      return {
        content: [{ type: "text" as const, text: `Removed ${email} from your company. Their next tool call will be refused.` }],
        structuredContent: { email, removed: true },
      };
    }
  );
}
