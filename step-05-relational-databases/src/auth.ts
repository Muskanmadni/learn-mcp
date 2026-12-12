import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { withCloudflare } from "better-auth-cloudflare";
import { fetchClientMetadataResource } from "./cimd-fetch.js";

export function getBaseUrl(env: Env): string {
  return env.BETTER_AUTH_URL ?? new URL("https://learn-mcp-step-05.workers.dev").toString();
}

/**
 * Better Auth is our OAuth authorization server. mcp() IS that server, so we
 * do not add oauthProvider() as a second plugin. jwt() supplies the signing
 * key and /jwks; cimd() is the preferred client identity mechanism and DCR is
 * kept only as the fallback older clients need.
 */
export function createAuth(env: Env) {
  const baseURL = getBaseUrl(env);
  const scopes = ["openid", "profile", "email", "offline_access", "mcp:read", "mcp:tools"];

  return betterAuth({
    baseURL,
    secret: env.BETTER_AUTH_SECRET,
    disabledPaths: ["/token"],
    ...withCloudflare(
      {
        d1Native: env.AUTH_DB,
        autoDetectIpAddress: false,
        geolocationTracking: false,
      },
      {
        emailAndPassword: { enabled: true },
        plugins: [
          jwt({ disableSettingJwtHeader: true }),
          organization(),
          mcp({
            loginPage: "/sign-in",
            consentPage: "/consent",
            resource: `${baseURL}/mcp`,
            scopes,
            allowDynamicClientRegistration: true,
            allowUnauthenticatedClientRegistration: true,
            clientRegistrationDefaultApplicationType: "infer",
            clientRegistrationDefaultScopes: scopes,
            refreshTokenReuseInterval: 0,
          }),
          cimd({
            fetchClientMetadataResource,
            metadataProfile: "mcp-2026-07-28",
          }),
        ],
      }
    ),
  });
}

export type AuthInstance = ReturnType<typeof createAuth>;
