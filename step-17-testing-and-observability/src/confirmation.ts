import {
  acceptedContent,
  createRequestStateCodec,
  inputRequired,
  type ServerContext,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "./tenant.js";

export const CONFIRMATION_WORD = "CONFIRM";
const confirmationSchema = z.object({ confirm: z.string().trim().min(1).max(80) });
const TTL_SECONDS = 120;

export interface ConfirmationPayload {
  orgId: string;
  userId: string;
  tool: string;
  argsHash: string;
  fingerprint: string;
  confirmWord: string;
  summary: string;
}

export interface ToolCallContext {
  mcpReq?: {
    inputResponses?: Record<string, unknown>;
    requestState?: <T = unknown>() => T | undefined;
    envelope?: { clientCapabilities?: { elicitation?: unknown } };
  };
}

/**
 * The codec's `bind` puts the verified company, user and MCP method into a
 * domain-separated HMAC tag; our `fingerprint` adds the tool name and a hash
 * of the exact arguments. Together with ttlSeconds they bind state to company,
 * user, tool, arguments and an expiry. The SDK checks HMAC, bind and expiry in
 * constant time on every echoed requestState (ServerOptions.requestState.verify).
 */
export function requestStateCodecFor(env: Env, tenant: TenantContext, ttlSeconds = TTL_SECONDS) {
  return createRequestStateCodec<ConfirmationPayload>({
    key: env.REQUEST_STATE_KEY,
    ttlSeconds,
    bind: () => `${tenant.orgId}\0${tenant.userId}\0tools/call`,
  });
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([key]) => key !== "confirmationToken")
      .sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

async function digestHex(data: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(data));
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function hmacHex(key: string, data: string): Promise<string> {
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", cryptoKey, new TextEncoder().encode(data));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function expectedPayload(env: Env, tenant: TenantContext, tool: string, args: Record<string, unknown>, summary: string): Promise<ConfirmationPayload> {
  const argsHash = await digestHex(stableStringify(args));
  const fingerprint = await hmacHex(
    env.REQUEST_STATE_KEY,
    `${tenant.orgId}\0${tenant.userId}\0${tool}\0${argsHash}`
  );
  return {
    orgId: tenant.orgId,
    userId: tenant.userId,
    tool,
    argsHash,
    fingerprint,
    confirmWord: CONFIRMATION_WORD,
    summary,
  };
}

function matches(expected: ConfirmationPayload, actual: ConfirmationPayload | undefined): boolean {
  return (
    Boolean(actual) &&
    actual!.orgId === expected.orgId &&
    actual!.userId === expected.userId &&
    actual!.tool === expected.tool &&
    constantTimeEqual(actual!.argsHash, expected.argsHash) &&
    constantTimeEqual(actual!.fingerprint, expected.fingerprint) &&
    actual!.confirmWord === expected.confirmWord
  );
}

function clientSupportsElicitation(ctx: ToolCallContext): boolean {
  return Boolean(ctx.mcpReq?.envelope?.clientCapabilities?.elicitation);
}

/**
 * Returns `{ confirmed: true }` after verifying sealed state, or an
 * `input_required` result (elicitation clients) / two-call text with a sealed
 * confirmation token (clients without elicitation).
 */
export async function checkConfirmation(
  env: Env,
  tenant: TenantContext,
  tool: string,
  args: Record<string, unknown>,
  ctx: ToolCallContext,
  summary: string,
  suppliedToken?: string
): Promise<{ confirmed: true } | { confirmed: false; response: unknown }> {
  const expected = await expectedPayload(env, tenant, tool, args, summary);
  const codec = requestStateCodecFor(env, tenant);
  const fallbackToken =
    suppliedToken ?? (typeof args.confirmationToken === "string" ? args.confirmationToken : undefined);
  const hasInputResponses = Boolean(ctx.mcpReq?.inputResponses);

  let decoded: ConfirmationPayload | undefined;
  if (fallbackToken) {
    try {
      decoded = await codec.verify(fallbackToken, {} as ServerContext);
    } catch {
      decoded = undefined;
    }
    if (!matches(expected, decoded)) {
      return {
        confirmed: false,
        response: {
          isError: true,
          content: [
            {
              type: "text",
              text: "Confirmation refused: the confirmation token is invalid, expired, changed or belongs to another company or user. Ask again to get a fresh token.",
            },
          ],
        },
      };
    }
    return { confirmed: true };
  }

  if (hasInputResponses) {
    const state = ctx.mcpReq?.requestState?.<ConfirmationPayload>();
    const answer = acceptedContent(ctx.mcpReq?.inputResponses, "confirm", confirmationSchema);
    if (matches(expected, state) && answer?.confirm === CONFIRMATION_WORD) {
      return { confirmed: true };
    }
  }

  const requestState = await codec.mint(expected, {} as ServerContext);
  if (clientSupportsElicitation(ctx)) {
    return {
      confirmed: false,
      response: inputRequired({
        inputRequests: {
          confirm: inputRequired.elicit({
            message: `${summary}\nThis cannot be undone. Type "${CONFIRMATION_WORD}" to confirm.`,
            requestedSchema: confirmationSchema,
          }),
        },
        requestState,
      }),
    };
  }
  return {
    confirmed: false,
    response: {
      content: [
        {
          type: "text",
          text: `${summary}\nThis cannot be undone. To confirm, call ${tool} again with the exact same arguments plus confirmationToken: ${requestState}`,
        },
      ],
      structuredContent: { confirmationToken: requestState, confirmWord: CONFIRMATION_WORD },
    },
  };
}
