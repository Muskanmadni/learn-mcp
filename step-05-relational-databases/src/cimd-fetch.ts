/**
 * Workers-safe CIMD metadata fetcher for Better Auth's cimd() plugin.
 *
 * Better Auth's Node transport is not available on Workers, so we inject our
 * own. It refuses redirects (301/302/303/307/308) but lets 304 Not Modified
 * through, because cimd() revalidates a cached document with If-None-Match.
 * All other methods/headers, the abort signal and HTTPS-only are preserved.
 */
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export async function fetchClientMetadataResource(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<Response> {
  const url = typeof input === "string" ? new URL(input) : input instanceof URL ? input : new URL(input.url);
  if (url.protocol !== "https:") {
    throw new Error("CIMD metadata URLs must use HTTPS.");
  }
  if (url.username || url.password) {
    throw new Error("CIMD metadata URLs must not contain credentials.");
  }

  const redirect = init?.redirect ?? "manual";
  if (redirect !== "manual") {
    throw new Error("CIMD metadata fetches must not follow redirects.");
  }

  const response = await fetch(url.toString(), {
    ...init,
    redirect: "manual",
  });

  if (REDIRECT_STATUSES.has(response.status)) {
    throw new Error(`CIMD metadata URL redirected (${response.status}); redirects are not allowed.`);
  }

  return response;
}
