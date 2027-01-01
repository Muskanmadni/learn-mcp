// Automated eval in two parts:
// 1) choice-only: read tools/list from staging, send each prompt to the Claude
//    API with those definitions, check tool choice and key arguments (no execution).
// 2) read-only connector run: attach the staging server through the Claude API's
//    MCP connector on read-only prompts and check the chosen tool.
// Requires ANTHROPIC_API_KEY and EVAL_MCP_TOKEN (bearer token for staging /mcp).
// Never logs secrets, tokens or full tool results.
import { readFileSync, writeFileSync } from "node:fs";

const cases = JSON.parse(readFileSync("evals/cases.json", "utf8"));
const baseUrl = process.env.EVAL_MCP_URL ?? "https://learn-mcp-step-18.muskanmadni153.workers.dev";
const mcpUrl = `${baseUrl}/mcp`;
const apiKey = process.env.ANTHROPIC_API_KEY;
const token = process.env.EVAL_MCP_TOKEN;
const model = process.env.EVAL_MODEL ?? "claude-sonnet-4-6";

function manualTemplate() {
  const rows = cases
    .map(
      (c) =>
        `| ${c.id} | ${c.prompt} | ${c.expectedTool} | ${c.expectedWidget ?? "—"} |  |  |  |  |  |  |`
    )
    .join("\n");
  writeFileSync(
    "evals/results-manual.md",
    `# Step 17 manual eval pass (30 prompts)\n\nAutomated run skipped: ANTHROPIC_API_KEY and/or EVAL_MCP_TOKEN not set. Per the step checklist, a complete manual pass replaces the automated run.\n\n| # | Prompt | Expected tool | Expected widget | Claude 1st | Claude final | ChatGPT 1st | ChatGPT final | Notes |\n|---|---|---|---|---|---|---|---|---|\n${rows}\n`
  );
}

if (!apiKey || !token) {
  console.log("Skipping automated evals: set ANTHROPIC_API_KEY and EVAL_MCP_TOKEN to run.");
  manualTemplate();
  console.log("Wrote evals/results-manual.md with the 30-prompt manual pass table.");
  process.exit(0);
}

const listRes = await fetch(mcpUrl, {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    Authorization: `Bearer ${token}`,
    "MCP-Protocol-Version": "2026-07-28",
    "Mcp-Method": "tools/list",
  },
  body: JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/list",
    params: {
      _meta: {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientCapabilities": {},
      },
    },
  }),
});
if (!listRes.ok) throw new Error(`tools/list failed: ${listRes.status}`);
const listBody = await listRes.json();
const tools = (listBody.result?.tools ?? []).map((t) => ({
  name: t.name,
  description: t.description ?? "",
  input_schema: t.inputSchema,
}));

async function ask(prompt, withConnector) {
  const body = {
    model,
    max_tokens: 512,
    tools,
    tool_choice: { type: "auto" },
    messages: [{ role: "user", content: prompt }],
  };
  if (withConnector) {
    body.tools = undefined;
    body.mcp_servers = [
      { type: "url", name: "stockroom", url: mcpUrl, authorization_token: token },
    ];
  }
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Claude API failed: ${res.status}`);
  return res.json();
}

function score(data, c) {
  const block = (data.content ?? []).find((b) => b.type === "tool_use");
  const toolOk = block?.name === c.expectedTool;
  const args = block?.input ?? {};
  const argsOk = Object.entries(c.expectedArgs ?? {}).every(
    ([k, v]) => String(args[k]) === String(v)
  );
  return { chosen: block?.name ?? "none", toolOk, argsOk, pass: toolOk && argsOk };
}

const lines = [];
for (const c of cases) {
  const data = await ask(c.prompt, false);
  const s = score(data, c);
  lines.push(
    `| ${c.id} | ${c.prompt} | ${c.expectedTool} | ${s.chosen} | ${s.argsOk ? "yes" : "no"} | ${c.expectedWidget ?? "—"} | ${s.pass ? "PASS" : "FAIL"} |`
  );
}
for (const c of cases.filter((x) => x.mode === "read-only")) {
  const data = await ask(c.prompt, true);
  const s = score(data, c);
  lines.push(
    `| ${c.id} (connector) | ${c.prompt} | ${c.expectedTool} | ${s.chosen} | ${s.argsOk ? "yes" : "no"} | API renders no widgets | ${s.pass ? "PASS" : "FAIL"} |`
  );
}
writeFileSync(
  "evals/results-auto.md",
  `# Step 17 automated eval results (${model})\n\n| Case | Prompt | Expected tool | Chosen tool | Args match | Widget | Result |\n|---|---|---|---|---|---|---|\n${lines.join("\n")}\n`
);
console.log(`Wrote evals/results-auto.md (${lines.length} rows).`);
