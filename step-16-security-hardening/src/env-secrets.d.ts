/**
 * Wrangler secrets are not present in wrangler.jsonc, so `wrangler types` in CI
 * (without .dev.vars) omits them from Env. Declare their types here; the values
 * live only in `wrangler secret put` / CI secrets, never in git.
 */
interface Env {
  BETTER_AUTH_SECRET: string;
  DATABASE_URL: string;
  REQUEST_STATE_KEY: string;
}

declare namespace Cloudflare {
  interface Env {
    BETTER_AUTH_SECRET: string;
    DATABASE_URL: string;
    REQUEST_STATE_KEY: string;
  }
}
