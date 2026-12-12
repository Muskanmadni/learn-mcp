import { requireMcpAuth } from "@better-auth/mcp";
import { McpServer, type AuthInfo } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { registerAdminTools } from "./admin.js";
import { createAuth, getBaseUrl } from "./auth.js";
import { resolveIdentity, type Identity } from "./identity.js";
import { registerNotesPrompt } from "./prompt.js";
import { registerNoteResources } from "./resources.js";
import { registerNotesTools } from "./notes.js";

/** AuthInfo is extended with the identity resolved from the verified token. */
type RequestAuthInfo = AuthInfo & { identity?: Identity };

/**
 * A fresh MCP server per request, built from the verified identity. No user,
 * company or note state ever lives in module scope; KV and D1 hold all state.
 */
function createServer(identity: Identity): McpServer {
  const server = new McpServer(
    { name: "learn-mcp-step-04", version: "0.1.0" },
    {
      capabilities: {
        resources: { listChanged: true },
        prompts: { listChanged: true },
      },
      instructions:
        "You are signed in. Tools and note:// resources are scoped to your user and company. Company and role come from the verified token, never from tool arguments.",
    }
  );

  registerNotesTools(server, env.NOTES, identity.keyPrefix, () =>
    mcpHandler.notify.resourcesChanged()
  );
  registerNoteResources(server, env.NOTES, identity.keyPrefix);
  registerNotesPrompt(server);
  registerAdminTools(server, env.AUTH_DB, identity);
  return server;
}

const mcpHandler = createMcpHandler(
  async (ctx) => {
    const identity = (ctx.authInfo as RequestAuthInfo | undefined)?.identity;
    if (!identity) {
      throw new Error("No verified identity on this request.");
    }
    return createServer(identity);
  },
  { legacy: "reject" }
);

function page(body: string): Response {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Stockroom sign in</title><style>body{font-family:system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem}label{display:block;margin-top:1rem}input{width:100%;padding:.5rem}button{margin-top:1rem;padding:.6rem 1rem}pre{white-space:pre-wrap;color:#b00}</style></head><body>${body}</body></html>`,
    { headers: { "Content-Type": "text/html; charset=utf-8" } }
  );
}

const SIGN_IN_HTML = `
  <h1>Sign in to Stockroom</h1>
  <p>Use the account your company gave you. On first sign-in we create your company automatically.</p>
  <form id="f"><label>Name (new users)<input name="name" autocomplete="name"></label>
  <label>Email<input name="email" type="email" autocomplete="email" required></label>
  <label>Password<input name="password" type="password" autocomplete="current-password" required minlength="8"></label>
  <button type="submit">Sign in / create account</button></form><pre id="err"></pre>
  <script>
    const q = new URLSearchParams(location.search);
    const oauth_query = q.get('oauth_query') || q.toString();
    document.getElementById('f').addEventListener('submit', async (e) => {
      e.preventDefault();
      const d = Object.fromEntries(new FormData(e.target));
      const err = document.getElementById('err'); err.textContent = '';
      const path = d.name ? 'sign-up/email' : 'sign-in/email';
      const r = await fetch('/api/auth/' + path, { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ ...d, oauth_query }) });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) { err.textContent = data.message || 'Sign-in failed'; return; }
      const c = await fetch('/api/auth/oauth2/continue', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ selected: true, oauth_query }) });
      const next = await c.json().catch(() => ({}));
      if (next.url) location.href = next.url; else location.href = '/';
    });
  </script>
`;

const CONSENT_HTML = `
  <h1>Authorize Stockroom</h1>
  <p>The AI app is asking to use your signed-in Stockroom account.</p>
  <form id="f"><label>Scopes<input id="scope" readonly></label><button type="submit">Allow</button></form>
  <button id="deny">Deny</button><pre id="err"></pre>
  <script>
    const q = new URLSearchParams(location.search);
    const oauth_query = q.get('oauth_query') || q.toString();
    document.getElementById('scope').value = q.get('scope') || 'mcp:read mcp:tools';
    async function consent(accept) {
      const r = await fetch('/api/auth/oauth2/consent', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ accept, oauth_query }) });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) { document.getElementById('err').textContent = data.message || 'Consent failed'; return; }
      if (data.url) location.href = data.url;
    }
    document.getElementById('f').addEventListener('submit', (e) => { e.preventDefault(); consent(true); });
    document.getElementById('deny').addEventListener('click', () => consent(false));
  </script>
`;

export default {
  async fetch(request: Request, workerEnv: Env, ctx: ExecutionContext): Promise<Response> {
    const auth = createAuth(workerEnv);
    const pathname = new URL(request.url).pathname;

    if (pathname === "/sign-in") return page(SIGN_IN_HTML);
    if (pathname === "/consent") return page(CONSENT_HTML);

    if (pathname === "/mcp") {
      const protectedHandler = requireMcpAuth(
        auth,
        async (req, claims) => {
          const identity = await resolveIdentity(auth, workerEnv, String(claims.sub));
          const authInfo: RequestAuthInfo = {
            token: request.headers.get("Authorization")?.replace(/^Bearer\s+/i, "") ?? "",
            clientId: String(claims.azp ?? "unknown"),
            scopes: String(claims.scope ?? "").split(" ").filter(Boolean),
            identity,
          };
          return mcpHandler.fetch(req, { authInfo });
        },
        { resource: `${getBaseUrl(workerEnv)}/mcp` }
      );
      return protectedHandler(request);
    }

    // Better Auth serves /api/auth/*, OAuth endpoints and the discovery docs.
    return auth.handler(request);
  },
};
