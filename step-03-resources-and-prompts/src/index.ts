import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { registerNotesTools } from "./notes.js";
import { registerNoteResources } from "./resources.js";
import { registerNotesPrompt } from "./prompt.js";

/**
 * A fresh server per request: no McpServer instance, tool state or note data
 * is shared between concurrent calls in the isolate. The NOTES KV namespace
 * is the only durable state, and every copy of the Worker can read it.
 */
function createServer(): McpServer {
  const server = new McpServer(
    { name: "learn-mcp-step-03", version: "0.1.0" },
    {
      capabilities: {
        resources: { listChanged: true },
        prompts: { listChanged: true },
      },
      instructions:
        "Tools for changing and finding notes are model-controlled. note:// resources are for attaching a specific note to the chat. The summarize_notes prompt is picked by the user.",
    }
  );

  // The handler lives at module scope so list-changed notifications reach open
  // subscriptions/listen streams belonging to this same handler instance.
  registerNotesTools(server, env.NOTES, () => mcpHandler.notify.resourcesChanged());
  registerNoteResources(server, env.NOTES);
  registerNotesPrompt(server);

  return server;
}

const mcpHandler = createMcpHandler(createServer);

export default {
  fetch(request: Request, workerEnv: Env, ctx: ExecutionContext): Promise<Response> {
    return mcpHandler(request, workerEnv, ctx);
  },
};
