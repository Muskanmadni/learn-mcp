import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

interface JsonRpcResponse<T = unknown> {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: T;
  error?: { code: number; message: string };
}

interface ToolCallResult {
  content: Array<{ type: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

/**
 * Parse either an application/json response or a text/event-stream (SSE) payload
 * returned by Streamable HTTP and extract the JSON-RPC message.
 */
async function parseMcpResponse<T>(response: Response): Promise<JsonRpcResponse<T>> {
  const contentType = response.headers.get("content-type") ?? "";
  const rawBody = await response.text();

  if (contentType.includes("application/json")) {
    return JSON.parse(rawBody) as JsonRpcResponse<T>;
  }

  if (contentType.includes("text/event-stream")) {
    const dataLines = rawBody
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .filter((line) => line.length > 0);

    for (const line of dataLines) {
      const parsed = JSON.parse(line) as JsonRpcResponse<T>;
      if ("result" in parsed || "error" in parsed) {
        return parsed;
      }
    }
  }

  throw new Error(`Unexpected MCP response (${response.status}, ${contentType}): ${rawBody}`);
}

async function callMcp<T>(
  method: string,
  params: Record<string, unknown> = {},
  id: string | number = 1
): Promise<{ status: number; payload: JsonRpcResponse<T> }> {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      Host: "localhost",
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params,
    }),
  });

  const payload = await parseMcpResponse<T>(response);
  return { status: response.status, payload };
}

describe("learn-mcp-step-01 remote MCP server", () => {
  it("returns 404 for non-/mcp routes", async () => {
    const response = await exports.default.fetch("http://localhost/");
    expect(response.status).toBe(404);
  });

  it("lists both greet and get_time tools", async () => {
    const { status, payload } = await callMcp<{
      tools: Array<{ name: string; description?: string }>;
    }>("tools/list");

    expect(status).toBe(200);
    expect(payload.error).toBeUndefined();
    const names = payload.result?.tools.map((t) => t.name);
    expect(names).toEqual(["greet", "get_time"]);
  });

  it("calls greet and returns text and structuredContent", async () => {
    const { status, payload } = await callMcp<ToolCallResult>("tools/call", {
      name: "greet",
      arguments: { name: "Muskan" },
    });

    expect(status).toBe(200);
    expect(payload.result?.isError).not.toBe(true);
    expect(payload.result?.content[0]?.text).toContain("Muskan");
    expect(payload.result?.structuredContent).toEqual({
      greeting: "Hello, Muskan! Welcome to Stockroom's remote MCP server on Cloudflare Workers.",
      name: "Muskan",
    });
  });

  it("calls get_time with default UTC, valid IANA timezone, and invalid timezone", async () => {
    const utcCall = await callMcp<ToolCallResult>("tools/call", {
      name: "get_time",
      arguments: {},
    });
    expect(utcCall.status).toBe(200);
    expect(utcCall.payload.result?.isError).not.toBe(true);
    expect(utcCall.payload.result?.structuredContent?.timezone).toBe("UTC");

    const karachiCall = await callMcp<ToolCallResult>("tools/call", {
      name: "get_time",
      arguments: { timezone: "Asia/Karachi" },
    });
    expect(karachiCall.status).toBe(200);
    expect(karachiCall.payload.result?.isError).not.toBe(true);
    expect(karachiCall.payload.result?.structuredContent?.timezone).toBe("Asia/Karachi");

    const invalidCall = await callMcp<ToolCallResult>("tools/call", {
      name: "get_time",
      arguments: { timezone: "Invalid/Zone" },
    });
    expect(invalidCall.status).toBe(200);
    expect(invalidCall.payload.result?.isError).toBe(true);
    expect(invalidCall.payload.result?.content[0]?.text).toContain("Invalid IANA timezone");
  });

  it("keeps no shared state across 20 concurrent greet requests", async () => {
    const names = Array.from({ length: 20 }, (_, index) => `Learner-${String(index + 1).padStart(2, "0")}`);

    const results = await Promise.all(
      names.map((name, index) =>
        callMcp<ToolCallResult>(
          "tools/call",
          {
            name: "greet",
            arguments: { name },
          },
          `concurrent-${index + 1}`
        )
      )
    );

    results.forEach(({ status, payload }, index) => {
      const expectedName = names[index]!;
      expect(status).toBe(200);
      expect(payload.error).toBeUndefined();
      expect(payload.id).toBe(`concurrent-${index + 1}`);
      expect(payload.result?.isError).not.toBe(true);
      expect(payload.result?.structuredContent?.name).toBe(expectedName);
      expect(payload.result?.content[0]?.text).toContain(expectedName);

      // Ensure no other concurrent caller's name leaked into this response.
      for (const otherName of names) {
        if (otherName !== expectedName) {
          expect(payload.result?.content[0]?.text).not.toContain(otherName);
        }
      }
    });
  });
});
