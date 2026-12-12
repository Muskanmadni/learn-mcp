import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

/**
 * FOR COMPARISON ONLY. This file is never registered in src/index.ts.
 *
 * It shows the kind of tool a model struggles to use: a vague name, no
 * description, a loose schema, one text blob instead of structured content,
 * no annotations and no useful errors. See COMPARISON.md next to this file.
 */
export function registerBadTool(server: McpServer): void {
  server.registerTool(
    "data",
    {
      inputSchema: z.object({ x: z.string().optional() }),
    },
    async () => {
      return { content: [{ type: "text" as const, text: "ok" }] };
    }
  );
}
