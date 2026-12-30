import { requireMcpAuth } from "@better-auth/mcp";
import { McpServer, type AuthInfo } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { registerAdminTools } from "./admin.js";
import { registerCompanyTools } from "./company.js";
import { createAuth, getBaseUrl } from "./auth.js";
import { resolveTenant } from "./identity.js";
import { registerProductionTools } from "./production.js";
import { registerRetrievalTools } from "./retrieval.js";
import { registerSalesTools } from "./sales.js";
import { registerWidgetResources } from "./widget-resources.js";
import { registerSkills } from "./skills.js";
import { registerDraftTools } from "./draft.js";
import { registerReportTools } from "./reports.js";
import { handleTasksRpc } from "./task-protocol.js";
import { handleEventsRpc } from "./events-protocol.js";
import { registerEventTools } from "./events.js";
import { CompanyEvents } from "./company-events.js";
import { eventMessageSchema } from "./events-schema.js";
import { processEventMessage, WebhookDeliveryError } from "./event-delivery.js";
import { assertTokenForThisServer, installToolGuards, UNTRUSTED_DATA_NOTICE } from "./security.js";
import { checkConfirmation, requestStateCodecFor, type ToolCallContext } from "./confirmation.js";
import { registerImportTools } from "./imports.js";
import { importMessageSchema } from "./import-queue.js";
import { PermanentImportError, handleDeadLetterMessage, ORDER_IMPORTS_DLQ, processImportMessage } from "./queue-consumer.js";
import type { TenantContext } from "./tenant.js";

/** AuthInfo is extended with the tenant resolved from the verified token. */
type RequestAuthInfo = AuthInfo & { tenant?: TenantContext };

const DESTRUCTIVE_TOOLS = new Set([
  "cancel_report",
  "remove_member",
  "clear_draft",
  "unsubscribe_from_events",
]);

/** A fresh MCP server per request, built only from the verified tenant. */
export function createServer(tenant: TenantContext): McpServer {
  const server = new McpServer(
    { name: "learn-mcp-step-17", version: "0.1.0" },
    {
      instructions:
        "You are signed in. Company, user, role and tier come from your verified token. No tool accepts a company or user id. To work in another company, reconnect the connector. " +
        UNTRUSTED_DATA_NOTICE,
      maxToolInputElements: 200,
      // The SDK verifies HMAC, bind and expiry in constant time before the
      // handler sees ctx.mcpReq.requestState(); checkConfirmation then checks
      // tool, arguments, company and user again.
      requestState: {
        verify: (state) => requestStateCodecFor(env, tenant).verify(state, {} as never),
      },
    }
  );

  installToolGuards(server, env, tenant, async (tool, args, ctx) => {
    if (!DESTRUCTIVE_TOOLS.has(tool)) return { confirmed: true };
    return checkConfirmation(
      env,
      tenant,
      tool,
      args,
      ctx as ToolCallContext,
      `Confirm the destructive action "${tool}" for your company.`
    );
  });

  registerSalesTools(server, env, tenant);
  registerProductionTools(server, env, tenant);
  registerCompanyTools(server, env, tenant);
  registerRetrievalTools(server, env, tenant);
  registerWidgetResources(server);
  registerSkills(server, env, tenant);
  registerDraftTools(server, env, tenant);
  registerReportTools(server, env, tenant);
  registerImportTools(server, env, tenant);
  registerEventTools(server, env, tenant);
  registerAdminTools(server, env.AUTH_DB, tenant);
  return server;
}

const mcpHandler = createMcpHandler(
  async (ctx) => {
    const tenant = (ctx.authInfo as RequestAuthInfo | undefined)?.tenant;
    if (!tenant) throw new Error("No verified tenant on this request.");
    return createServer(tenant);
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
    const post = (path, body) => fetch('/api/auth/' + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    document.getElementById('f').addEventListener('submit', async (e) => {
      e.preventDefault();
      const d = Object.fromEntries(new FormData(e.target));
      const err = document.getElementById('err'); err.textContent = '';
      const name = String(d.name || '').trim();
      // The signed query lives in the OAuth state cookie set by /authorize, so
      // only /oauth2/continue needs oauth_query here.
      const base = { email: String(d.email || '').trim(), password: d.password };
      // Always try signing in first: an autofilled Name must not send an existing
      // user to sign-up, which would fail with "User already exists".
      let r = await post('sign-in/email', base);
      let data = await r.json().catch(() => ({}));
      if (!r.ok && name) {
        const up = await post('sign-up/email', { ...base, name });
        const upData = await up.json().catch(() => ({}));
        if (up.ok) { r = up; data = upData; }
        else if (!(upData.message || '').toLowerCase().includes('already exists')) { r = up; data = upData; }
      }
      if (!r.ok) { err.textContent = data.message || 'Sign-in failed'; return; }
      const c = await post('oauth2/continue', { selected: true, oauth_query });
      const next = await c.json().catch(() => ({}));
      if (next.url) location.href = next.url; else location.href = '/';
    });
  </script>
`;

const ACCEPT_HTML = `
  <h1>Accept an invitation</h1>
  <p>Sign in with the invited email, then accept. This works in an incognito window too.</p>
  <form id="f">
    <label>Invited email<input id="email" type="email" required autocomplete="email"></label>
    <label>Password<input id="password" type="password" required minlength="8" autocomplete="current-password"></label>
    <label>Name (only if this is a new account)<input id="name" autocomplete="name"></label>
    <button type="submit">Sign in / create account and accept</button>
  </form><pre id="out"></pre>
  <script>
    const id = new URLSearchParams(location.search).get('id');
    const out = document.getElementById('out');
    document.getElementById('f').addEventListener('submit', async (e) => {
      e.preventDefault(); out.textContent = '';
      if (!id) { out.textContent = 'Missing invitation id.'; return; }
      const email = document.getElementById('email').value;
      const password = document.getElementById('password').value;
      const name = document.getElementById('name').value.trim();
      const base = { email, password };
      let signIn = await fetch('/api/auth/sign-in/email', {
        method: 'POST', headers: {'Content-Type':'application/json'},
        body: JSON.stringify(base)
      });
      let signed = await signIn.json().catch(() => ({}));
      if (!signIn.ok && name) {
        const up = await fetch('/api/auth/sign-up/email', {
          method: 'POST', headers: {'Content-Type':'application/json'},
          body: JSON.stringify({ ...base, name })
        });
        const upData = await up.json().catch(() => ({}));
        if (up.ok) { signIn = up; signed = upData; }
        else if (!(upData.message || '').toLowerCase().includes('already exists')) { signIn = up; signed = upData; }
      }
      if (!signIn.ok) { out.textContent = signed.message || 'Sign-in failed.'; return; }
      const accepted = await fetch('/api/auth/organization/accept-invitation', {
        method: 'POST', headers: {'Content-Type':'application/json'},
        body: JSON.stringify({ invitationId: id })
      });
      const data = await accepted.json().catch(() => ({}));
      out.textContent = accepted.ok
        ? 'Invitation accepted. Reconnect the connector as this user to use that company.'
        : (data.message || 'Could not accept the invitation.');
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
    if (pathname === "/accept-invitation") return page(ACCEPT_HTML);

    if (pathname === "/mcp") {
      const protectedHandler = requireMcpAuth(
        auth,
        async (req, claims) => {
          const base = getBaseUrl(workerEnv);
          // Independent second guard: the token must be for this server only.
          assertTokenForThisServer(claims as Record<string, unknown>, `${base}/api/auth`, `${base}/mcp`);
          const tenant = await resolveTenant(auth, workerEnv, String(claims.sub));
          const authInfo: RequestAuthInfo = {
            token: request.headers.get("Authorization")?.replace(/^Bearer\s+/i, "") ?? "",
            clientId: String(claims.azp ?? "unknown"),
            scopes: String(claims.scope ?? "").split(" ").filter(Boolean),
            tenant,
          };
          const bodyText = await req.text();
          const forward = (text: string) =>
            mcpHandler.fetch(
              new Request(req.url, { method: req.method, headers: req.headers, body: text }),
              { authInfo }
            );
          const eventsResponse = await handleEventsRpc(req, bodyText, tenant, workerEnv, forward);
          if (eventsResponse) return eventsResponse;
          const taskResponse = await handleTasksRpc(req, bodyText, tenant, workerEnv, forward);
          return taskResponse ?? forward(bodyText);
        },
        { resource: `${getBaseUrl(workerEnv)}/mcp` }
      );
      return protectedHandler(request);
    }

    return auth.handler(request);
  },

  /**
   * One Worker serves /mcp and consumes both queues. Bad messages are acked with
   * a recorded reason; transient errors call message.retry() so Cloudflare retries
   * them and then moves them to the dead-letter queue.
   */
  async queue(batch: MessageBatch<unknown>, workerEnv: Env, _ctx: ExecutionContext): Promise<void> {
    if (batch.queue === "learn-mcp-step-17-events" || batch.queue === "learn-mcp-step-17-events-dlq") {
      for (const message of batch.messages) {
        const parsed = eventMessageSchema.safeParse(message.body);
        if (!parsed.success || batch.queue === "learn-mcp-step-17-events-dlq") {
          console.warn("Dropping malformed or dead-letter event message:", parsed.error?.issues[0]?.message ?? "DLQ");
          message.ack();
          continue;
        }
        try {
          await processEventMessage(workerEnv, parsed.data);
          message.ack();
        } catch (error) {
          if (error instanceof WebhookDeliveryError && error.permanent) {
            console.warn("Event delivery refused permanently:", error.message);
            message.ack();
          } else {
            console.error("Event delivery failed, retrying:", (error as Error).message);
            message.retry();
          }
        }
      }
      return;
    }
    const isDlq = batch.queue === ORDER_IMPORTS_DLQ;
    for (const message of batch.messages) {
      const parsed = importMessageSchema.safeParse(message.body);
      if (!parsed.success) {
        console.warn("Dropping malformed order-import message:", parsed.error.issues[0]?.message);
        message.ack();
        continue;
      }
      try {
        if (isDlq) await handleDeadLetterMessage(workerEnv, parsed.data);
        else await processImportMessage(workerEnv, parsed.data);
        message.ack();
      } catch (error) {
        if (error instanceof PermanentImportError) {
          console.warn("Order-import message refused permanently:", error.message);
          message.ack();
        } else {
          console.error("Order-import message failed, retrying:", (error as Error).message);
          message.retry();
        }
      }
    }
  },
};

export { UserState } from "./user-state.js";
export { CompanyEvents } from "./company-events.js";

export { SalesReportWorkflow } from "./report-workflow.js";
