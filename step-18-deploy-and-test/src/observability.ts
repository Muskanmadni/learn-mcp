/**
 * Structured JSON logs and OTel-style spans on Cloudflare Workers.
 * Only known, non-sensitive attributes are emitted: never arguments, tokens,
 * connection strings, secrets or full personal data.
 */
const ALLOWED_ATTRS = new Set([
  "org",
  "user",
  "requestId",
  "tool",
  "outcome",
  "error_type",
  "queue",
  "workflow",
  "span_kind",
]);

function safeAttrs(attrs: Record<string, string | number | boolean | undefined>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(attrs)) {
    if (ALLOWED_ATTRS.has(key) && value !== undefined) out[key] = value;
  }
  return out;
}

export function logStructured(
  event: string,
  attrs: Record<string, string | number | boolean | undefined> = {}
): void {
  console.log(
    JSON.stringify({
      evt: event,
      ts: new Date().toISOString(),
      ...safeAttrs(attrs),
    })
  );
}

/** Custom span around database, queue and workflow calls, correlated by requestId. */
export async function withSpan<T>(
  name: string,
  attrs: Record<string, string | number | boolean | undefined>,
  fn: () => Promise<T>
): Promise<T> {
  const start = Date.now();
  const span_id = crypto.randomUUID().slice(0, 16);
  try {
    const result = await fn();
    logStructured("span", {
      ...attrs,
      span_kind: name,
      span_id,
      duration_ms: Date.now() - start,
      outcome: "ok",
    });
    return result;
  } catch (error) {
    logStructured("span", {
      ...attrs,
      span_kind: name,
      span_id,
      duration_ms: Date.now() - start,
      outcome: "error",
      error_type: (error as Error)?.name ?? "Error",
    });
    throw error;
  }
}
