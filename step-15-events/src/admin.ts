import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "./tenant.js";

const noInputSchema = z.object({});
const memberSchema = z.object({
  userId: z.string(),
  name: z.string(),
  email: z.string(),
  role: z.string(),
});

/** Admin-only. The role is checked in the handler on every call, not just hidden from tools/list. */
export function registerAdminTools(
  server: McpServer,
  db: D1Database,
  identity: TenantContext
): void {
  server.registerTool(
    "list_company_members",
    {
      title: "List Company Members",
      description:
        "List the people in the signed-in user's company and their roles. Use only when an admin needs to see who works for their company; members cannot use this tool.",
      inputSchema: noInputSchema,
      outputSchema: z.object({ organizationId: z.string(), members: z.array(memberSchema) }),
      annotations: {
        title: "List Company Members",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      if (identity.role !== "admin" && identity.role !== "owner") {
        return {
          isError: true as const,
          content: [
            {
              type: "text" as const,
              text: `403 Forbidden: your role is "${identity.role}". Only an admin or owner of this company may list its members. Ask an admin if you need this information.`,
            },
          ],
        };
      }

      const result = await db
        .prepare(
          "SELECT m.userId, u.name, u.email, m.role FROM member m JOIN user u ON u.id = m.userId WHERE m.organizationId = ? ORDER BY u.name ASC"
        )
        .bind(identity.orgId)
        .all<{ userId: string; name: string; email: string; role: string }>();

      const lines = result.results.map(
        (row, index) => `${index + 1}. ${row.name} | ${row.email} | ${row.role}`
      );
      return {
        content: [
          {
            type: "text" as const,
            text: [`${result.results.length} member(s) in your company.`, ...lines].join("\n"),
          },
        ],
        structuredContent: { organizationId: identity.orgId, members: result.results },
      };
    }
  );
}
