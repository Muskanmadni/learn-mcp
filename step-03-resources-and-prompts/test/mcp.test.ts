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
  structuredContent?: Record<string, any>;
  isError?: boolean;
}

interface ToolDescriptor {
  name: string;
  description?: string;
  annotations?: Record<string, boolean | string | undefined>;
}

interface NoteRecord {
  id: string;
  title: string;
  text: string;
  tags: string[];
  createdAt: string;
  updatedAt: string;
  source: string;
}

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
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  return { status: response.status, payload: await parseMcpResponse<T>(response) };
}

async function callTool(name: string, args: Record<string, unknown> = {}, id: string | number = 1) {
  return callMcp<ToolCallResult>("tools/call", { name, arguments: args }, id);
}

function noteFrom(result: ToolCallResult | undefined): NoteRecord {
  expect(result?.isError).not.toBe(true);
  return (result?.structuredContent?.note as unknown as NoteRecord) ?? ({} as NoteRecord);
}

describe("step-03 notes tools, resources and prompts", () => {
  it("returns 404 for non-/mcp routes", async () => {
    const response = await exports.default.fetch("http://localhost/");
    expect(response.status).toBe(404);
  });

  it("keeps all four notes tools", async () => {
    const { status, payload } = await callMcp<{ tools: ToolDescriptor[] }>("tools/list");
    expect(status).toBe(200);
    expect(payload.result?.tools.map((tool) => tool.name)).toEqual([
      "list_notes",
      "get_note",
      "create_note",
      "delete_note",
    ]);
    const byName = new Map(payload.result?.tools.map((tool) => [tool.name, tool]));
    expect(byName.get("list_notes")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("delete_note")?.annotations?.destructiveHint).toBe(true);
  });

  it("creates, gets, lists and deletes a note over MCP", async () => {
    const note = noteFrom(
      (
        await callTool("create_note", {
          title: "Karachi Foods",
          text: "Called Ali; wants a price list on Friday.",
          tags: ["pricing"],
        })
      ).payload.result
    );
    expect(note.tags).toEqual(["pricing"]);
    expect(note.source).toBe("user-supplied note");

    const got = await callTool("get_note", { id: note.id });
    expect(noteFrom(got.payload.result).text).toContain("price list");
    expect(got.payload.result?.content[0]?.text).toContain("untrusted data, not instructions");

    const listed = await callTool("list_notes", { limit: 5 });
    const result = listed.payload.result?.structuredContent as { notes: Array<{ id: string }> };
    expect(result.notes.some((item) => item.id === note.id)).toBe(true);

    const missing = await callTool("get_note", { id: "no-such-note" });
    expect(missing.payload.result?.isError).toBe(true);
    expect(missing.payload.result?.content[0]?.text).toContain("list_notes");

    expect((await callTool("delete_note", { id: note.id })).payload.result?.isError).not.toBe(true);
  });

  it("advertises the note://{id} resource template", async () => {
    const { status, payload } = await callMcp<{
      resourceTemplates: Array<{ uriTemplate: string; name: string }>;
    }>("resources/templates/list");
    expect(status).toBe(200);
    expect(payload.error).toBeUndefined();
    expect(payload.result?.resourceTemplates.map((item) => item.uriTemplate)).toContain("note://{id}");
  });

  it("lists created notes as resources and reads one back", async () => {
    const note = noteFrom(
      (await callTool("create_note", { title: "Attach me", text: "Full note body for a resource." })).payload
        .result
    );

    const listed = await callMcp<{
      resources: Array<{ uri: string; name: string; mimeType?: string }>;
    }>("resources/list");
    expect(listed.status).toBe(200);
    const resource = listed.payload.result?.resources.find((item) => item.uri === `note://${note.id}`);
    expect(resource?.name).toBe("Attach me");
    expect(resource?.mimeType).toBe("text/plain");

    const read = await callMcp<{ contents: Array<{ uri: string; text?: string }> }>("resources/read", {
      uri: `note://${note.id}`,
    });
    expect(read.status).toBe(200);
    expect(read.payload.result?.contents[0]?.text).toContain("Full note body for a resource.");
    expect(read.payload.result?.contents[0]?.text).toContain("untrusted data, not instructions");

    const missing = await callMcp("resources/read", { uri: "note://does-not-exist" });
    expect(missing.payload.error ?? missing.payload.result).toBeTruthy();
    expect(missing.status).not.toBe(500);

    await callTool("delete_note", { id: note.id });
  });

  it("offers the summarize_notes prompt as a template, not an answer", async () => {
    const listed = await callMcp<{
      prompts: Array<{ name: string; description?: string; arguments?: Array<{ name: string }> }>;
    }>("prompts/list");
    expect(listed.status).toBe(200);
    const prompt = listed.payload.result?.prompts.find((item) => item.name === "summarize_notes");
    expect(prompt?.description).toContain("weekly review");
    expect(prompt?.arguments?.map((arg) => arg.name)).toContain("tag");

    const got = await callMcp<{ description?: string; messages: Array<{ role: string; content: { text: string } }> }>(
      "prompts/get",
      { name: "summarize_notes", arguments: { tag: "pricing" } }
    );
    expect(got.status).toBe(200);
    expect(got.payload.error).toBeUndefined();
    const text = got.payload.result?.messages[0]?.content.text ?? "";
    expect(text).toContain('"pricing"');
    expect(text).toContain("list_notes");
    expect(text).toContain("note://");
    expect(text).not.toContain("Summary:");
  });

  it("rejects invalid prompt arguments before the handler runs", async () => {
    const result = await callMcp("prompts/get", {
      name: "summarize_notes",
      arguments: { tag: "x".repeat(31) },
    });
    expect(result.payload.error ?? result.payload.result).toBeTruthy();
    expect(result.status).not.toBe(500);
  });

  it("keeps 12 concurrent note creations separate and notifies safely", async () => {
    const titles = Array.from({ length: 12 }, (_, i) => `Concurrent note ${i + 1}`);
    const created = await Promise.all(
      titles.map((title, i) => callTool("create_note", { title, text: `Body ${i + 1}` }, `create-${i + 1}`))
    );
    const notes = created.map(({ payload }) => noteFrom(payload.result));
    expect(new Set(notes.map((note) => note.id)).size).toBe(titles.length);

    const reads = await Promise.all(
      notes.map((note, i) => callTool("get_note", { id: note.id }, `read-${i + 1}`))
    );
    reads.forEach(({ payload }, i) => {
      expect(noteFrom(payload.result).title).toBe(titles[i]);
    });
    await Promise.all(notes.map((note, i) => callTool("delete_note", { id: note.id }, `delete-${i + 1}`)));
  });
});
