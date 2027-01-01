/**
 * Wrangler marks bindings inherited by environments as optional in its generated
 * __BaseEnv_Env. Both staging and production bind the same D1, Hyperdrive, AI
 * and Durable Object namespaces, so tighten them to required here.
 */
interface Env {
  AUTH_DB: D1Database;
  HYPERDRIVE: Hyperdrive;
  HYPERDRIVE_ENTERPRISE: Hyperdrive;
  AI: Ai;
  USER_STATE: DurableObjectNamespace<import("./index.js").UserState>;
  COMPANY_EVENTS: DurableObjectNamespace<import("./index.js").CompanyEvents>;
}

declare namespace Cloudflare {
  interface Env {
    AUTH_DB: D1Database;
    HYPERDRIVE: Hyperdrive;
    HYPERDRIVE_ENTERPRISE: Hyperdrive;
    AI: Ai;
    USER_STATE: DurableObjectNamespace<import("./index.js").UserState>;
    COMPANY_EVENTS: DurableObjectNamespace<import("./index.js").CompanyEvents>;
  }
}
