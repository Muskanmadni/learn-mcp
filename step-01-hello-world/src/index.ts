import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { registerTools } from "./tools.js";

/**
 * Factory called on every inbound /mcp request so no McpServer instance or
 * request state is ever shared across concurrent requests in the isolate.
 */
function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-01",
    version: "0.1.0",
  });

  registerTools(server);
  return server;
}

// Create the stateless Streamable HTTP handler once at module scope.
// It holds no request state and invokes createServer() per request.
const mcpHandler = createMcpHandler(createServer);

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return mcpHandler(request, env, ctx);
  },
};
