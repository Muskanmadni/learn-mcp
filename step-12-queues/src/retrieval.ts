import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { embed, vectorLiteral } from "./embed.js";
import { forTenant, query } from "./db.js";
import type { TenantContext } from "./tenant.js";
import { checkWriteLimit, rateLimitError } from "./user-state.js";

export const SIMILARITY_THRESHOLD = 0.48;

/** One rule per passage, with its line number, so every answer can cite it. */
export function splitRules(content: string): Array<{ line: number; text: string }> {
  return content
    .split(/\r?\n/)
    .map((text, index) => ({ line: index + 1, text: text.trim() }))
    .filter((item) => /^\d+\./.test(item.text));
}

function slug(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80);
}

const questionInput = z.object({
  question: z.string().trim().min(1, "Question must not be empty.").max(500).describe("The policy question in the user's own words."),
});

const productInput = z.object({
  query: z.string().trim().min(1).max(300).describe("What the customer wants, in their own words, e.g. 'keeping vaccines cold'."),
});

const documentInput = z.object({
  title: z.string().trim().min(1).max(120).describe("Title of the policy document."),
  content: z.string().trim().min(20).max(20000).describe("Numbered rules, one per line, e.g. '1. ...'"),
});

export function registerRetrievalTools(
  server: McpServer,
  env: Env,
  ctx: TenantContext
): void {
  server.registerTool(
    "search_sales_policy",
    {
      title: "Search Sales Policy",
      description:
        "Search your company's sales policies by meaning, not keywords. Use for questions about discounts, returns, credit terms or other policy rules. Returns up to three passages with their document and line number; cite the document and line when you use one. If it abstains, say the policies do not cover the question.",
      inputSchema: questionInput,
      annotations: {
        title: "Search Sales Policy",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ question }) => {
      const [vector] = await embed(env, [question]);
      const rows = await query<{
        document_id: string;
        title: string;
        line: number;
        content: string;
        similarity: number;
      }>(
        env,
        `SELECT p.document_id, d.title, p.line, p.content,
                1 - (p.embedding <=> $2::vector) AS similarity
         FROM policy_passages p
         JOIN policy_documents d ON d.org_id = p.org_id AND d.document_id = p.document_id
         WHERE p.org_id = $1
         ORDER BY p.embedding <=> $2::vector
         LIMIT 3`,
        [ctx.orgId, vectorLiteral(vector!)],
        ctx
      );
      const passages = rows.filter((row) => row.similarity >= SIMILARITY_THRESHOLD);
      const abstained = passages.length === 0;
      const text = abstained
        ? "No policy passage is close enough to this question. Abstain: say the company's policies do not cover it."
        : passages
            .map(
              (row) =>
                `${row.title} (${row.document_id}) line ${row.line}, similarity ${row.similarity.toFixed(3)}: ${row.content}`
            )
            .join("\n");

      return {
        content: [{ type: "text" as const, text }],
        structuredContent: {
          question,
          passages,
          abstained,
          message: abstained ? "The policies do not cover this question." : "Cite the document and line you use.",
        },
      };
    }
  );

  server.registerTool(
    "find_products",
    {
      title: "Find Products by Meaning",
      description:
        "Find your company's products from their descriptions by meaning, e.g. 'something for keeping vaccines cold'. Use when the user describes what they need rather than naming a product. Cited results include the product name and description.",
      inputSchema: productInput,
      annotations: {
        title: "Find Products by Meaning",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ query: text }) => {
      const [vector] = await embed(env, [text]);
      const rows = await query<{
        product_id: string;
        name: string;
        description: string | null;
        similarity: number;
      }>(
        env,
        `SELECT product_id, name, description, 1 - (description_embedding <=> $2::vector) AS similarity
         FROM products
         WHERE org_id = $1 AND description_embedding IS NOT NULL
         ORDER BY description_embedding <=> $2::vector
         LIMIT 5`,
        [ctx.orgId, vectorLiteral(vector!)],
        ctx
      );
      const products = rows.filter((row) => row.similarity >= SIMILARITY_THRESHOLD);
      const lineText = products.length
        ? products.map((row) => `${row.name}: ${row.description ?? ""} (similarity ${row.similarity.toFixed(3)})`).join("\n")
        : "No product description is close enough to this request.";
      return {
        content: [{ type: "text" as const, text: lineText }],
        structuredContent: { query: text, products, abstained: products.length === 0 },
      };
    }
  );

  server.registerTool(
    "add_policy_document",
    {
      title: "Add a Policy Document",
      description:
        "Admin only. Add or replace a numbered sales policy document for your company, embedding one passage per rule so later answers can cite it. Use when an admin asks to add or update a policy.",
      inputSchema: documentInput,
      outputSchema: z.object({ documentId: z.string(), passages: z.number().int() }),
      annotations: {
        title: "Add a Policy Document",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ title, content }) => {
      const limit = await checkWriteLimit(env, ctx.orgId, ctx.userId);
      if (!limit.allowed) return rateLimitError(limit.retryAfterMs, limit.windowMin);

      if (ctx.role !== "admin" && ctx.role !== "owner") {
        return {
          isError: true as const,
          content: [
            {
              type: "text" as const,
              text: `403 Forbidden: your role is "${ctx.role}". Only an admin or owner may add policy documents.`,
            },
          ],
        };
      }
      const rules = splitRules(content);
      if (rules.length === 0 || rules.length > 500) {
        return {
          isError: true as const,
          content: [
            {
              type: "text" as const,
              text: "The document must have between 1 and 500 numbered rules, one per line. What to do: number each rule like '1. ...' and try again.",
            },
          ],
        };
      }
      const vectors = await embed(env, rules.map((rule) => rule.text));
      const documentId = slug(title) || crypto.randomUUID();
      await forTenant(env, ctx, async (client) => {
        await client.query("DELETE FROM policy_passages WHERE org_id=$1 AND document_id=$2", [ctx.orgId, documentId]);
        await client.query(
          `INSERT INTO policy_documents (org_id, document_id, title) VALUES ($1,$2,$3)
           ON CONFLICT (org_id, document_id) DO UPDATE SET title=EXCLUDED.title, updated_at=now()`,
          [ctx.orgId, documentId, title]
        );
        for (const [index, rule] of rules.entries()) {
          await client.query(
            `INSERT INTO policy_passages (org_id, document_id, line, content, embedding)
             VALUES ($1,$2,$3,$4,$5::vector)`,
            [ctx.orgId, documentId, rule.line, rule.text, vectorLiteral(vectors[index]!)]
          );
        }
      });

      return {
        content: [
          {
            type: "text" as const,
            text: `Saved document "${title}" with ${rules.length} numbered passage(s) for your company.`,
          },
        ],
        structuredContent: { documentId, passages: rules.length },
      };
    }
  );
}
