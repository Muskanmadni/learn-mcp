import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { registerNotesTools } from "./notes.js";

/**
 * A fresh server per request: no McpServer instance, tool state or note data
 * is ever shared between concurrent calls in the isolate. The only durable
 * state is the NOTES KV namespace, which every copy of the Worker can read.
 */
function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-02",
    version: "0.1.0",
  });

  registerNotesTools(server, env.NOTES);
  return server;
}

// Create the stateless Streamable HTTP handler once at module scope.
const mcpHandler = createMcpHandler(createServer);

export default {
  fetch(request: Request, workerEnv: Env, ctx: ExecutionContext): Promise<Response> {
    return mcpHandler(request, workerEnv, ctx);
  },
};
