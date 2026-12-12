import { env } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import type { AuthInstance } from "../src/auth.js";
import { fetchClientMetadataResource } from "../src/cimd-fetch.js";
import { resolveIdentity } from "../src/identity.js";
import { schemaSql } from "./schema.js";

describe("step-04 auth and tenant isolation", () => {
  beforeAll(async () => {
    // D1.exec() in the Workers test runtime takes one statement at a time.
    for (const statement of schemaSql.split(";").map((s) => s.trim()).filter(Boolean)) {
      await env.AUTH_DB.prepare(statement).run();
    }
  });

  it("challenges an unauthenticated /mcp request with discovery info", async () => {
    const response = await exports.default.fetch("http://localhost/mcp", {
      method: "POST",
      headers: {
        Host: "localhost",
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });

    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toMatch(/Bearer|resource_metadata/i);
  });

  it("serves protected-resource metadata and the sign-in/consent pages", async () => {
    const metadata = await exports.default.fetch("http://localhost/.well-known/oauth-protected-resource");
    expect(metadata.status).toBe(200);
    const doc = (await metadata.json()) as { authorization_servers?: string[] };
    expect(doc.authorization_servers?.length).toBeGreaterThan(0);

    for (const path of ["/sign-in", "/consent"]) {
      const page = await exports.default.fetch(`http://localhost${path}`);
      expect(page.status).toBe(200);
      expect(await page.text()).toContain("<form");
    }
  });

  it("refuses CIMD redirects and non-HTTPS URLs, but allows 304 Not Modified", async () => {
    await expect(
      fetchClientMetadataResource("http://chatgpt.com/oauth/client.json")
    ).rejects.toThrow(/HTTPS/i);
    await expect(
      fetchClientMetadataResource("https://user:pass@chatgpt.com/oauth/client.json")
    ).rejects.toThrow(/credentials/i);

    const originalFetch = globalThis.fetch;
    try {
      for (const status of [301, 302, 303, 307, 308]) {
        globalThis.fetch = async () =>
          new Response(null, { status, headers: { Location: "https://evil.example/" } });
        await expect(
          fetchClientMetadataResource("https://chatgpt.com/oauth/client.json")
        ).rejects.toThrow(/redirected/i);
      }
      globalThis.fetch = async () => new Response(null, { status: 304 });
      const notModified = await fetchClientMetadataResource("https://chatgpt.com/oauth/client.json");
      expect(notModified.status).toBe(304);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("scopes every user to their own company and KV prefix", async () => {
    const alice = crypto.randomUUID();
    const bob = crypto.randomUUID();
    const orgA = crypto.randomUUID();
    const orgB = crypto.randomUUID();
    const now = new Date().toISOString();

    await env.AUTH_DB.batch([
      env.AUTH_DB.prepare(
        "INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)"
      ).bind(alice, "Alice", `alice-${alice}@example.test`, now, now),
      env.AUTH_DB.prepare(
        "INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)"
      ).bind(bob, "Bob", `bob-${bob}@example.test`, now, now),
      env.AUTH_DB.prepare(
        "INSERT INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)"
      ).bind(orgA, "Company A", `company-a-${orgA}`, now),
      env.AUTH_DB.prepare(
        "INSERT INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)"
      ).bind(orgB, "Company B", `company-b-${orgB}`, now),
      env.AUTH_DB.prepare(
        "INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)"
      ).bind(crypto.randomUUID(), orgA, alice, "admin", now),
      env.AUTH_DB.prepare(
        "INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)"
      ).bind(crypto.randomUUID(), orgB, bob, '"member"', now),
    ]);

    const auth = {} as AuthInstance; // no company creation needed: both users have memberships
    const a = await resolveIdentity(auth, env, alice);
    const b = await resolveIdentity(auth, env, bob);

    expect(a.orgId).toBe(orgA);
    expect(b.orgId).toBe(orgB);
    expect(a.role).toBe("admin");
    expect(b.role).toBe("member");
    expect(a.keyPrefix).toBe(`org:${orgA}:user:${alice}:note:`);
    expect(b.keyPrefix).toBe(`org:${orgB}:user:${bob}:note:`);
    expect(a.keyPrefix).not.toBe(b.keyPrefix);

    await env.NOTES.put(`${a.keyPrefix}shared-id`, JSON.stringify({ title: "Alice's private note" }));
    expect(await env.NOTES.get(`${a.keyPrefix}shared-id`)).not.toBeNull();
    expect(await env.NOTES.get(`${b.keyPrefix}shared-id`)).toBeNull();
    const bNotes = await env.NOTES.list({ prefix: b.keyPrefix });
    expect(bNotes.keys).toHaveLength(0);
  });
});
