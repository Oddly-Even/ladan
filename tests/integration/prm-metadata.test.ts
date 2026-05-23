/**
 * RFC 9728 Protected Resource Metadata endpoints. Two GET surfaces:
 *   - `/.well-known/oauth-protected-resource` — consolidated, every
 *     oauth-mode server's effective scopes unioned.
 *   - `/.well-known/oauth-protected-resource/mcp/[slug]` — per-resource,
 *     used by the `WWW-Authenticate: resource_metadata=` hint.
 *
 * Both must publish the EFFECTIVE scopes (post-inheritance) so clients
 * don't need to know about default-vs-override on the server side.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { createMcpServerFromTemplate } from "@/lib/mcp/mcp-servers";
import { closeQueueConnections } from "@/lib/queue/queues";
import { _resetConfigCache } from "@/lib/config";
// PRM is hosted under `/api/oauth-protected-resource` and reached by clients
// via a next.config.mjs rewrite from `/.well-known/oauth-protected-resource`.
// See `src/proxy.ts` for the matching `/.well-known/` bypass branch.
import { GET as prmConsolidated } from "@/app/api/oauth-protected-resource/route";
import { GET as prmPerSlug } from "@/app/api/oauth-protected-resource/mcp/[slug]/route";
import "@/mcp-templates";

const BASE_URL = "http://localhost:3001";
const FAKE_ISSUER = "https://issuer.example/realms/test";

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  process.env.OAUTH_ISSUER = FAKE_ISSUER;
  process.env.OAUTH_DEFAULT_SCOPES = "mcp:basic";
  process.env.PUBLIC_BASE_URL = BASE_URL;
  _resetConfigCache();
  await db.execute(sql`TRUNCATE mcp_server RESTART IDENTITY CASCADE`);
});

async function createOAuth(slug: string, requiredScopes: string[] | null) {
  return createMcpServerFromTemplate({
    slug,
    name: `prm ${slug}`,
    templateId: "grounding",
    parameterValues: {
      organization_name: "Test",
      language: "en",
      timezone: "UTC",
      extra_context: "",
    },
    auth: { mode: "oauth", requiredScopes },
  });
}

async function createStatic(slug: string) {
  return createMcpServerFromTemplate({
    slug,
    name: `prm-static ${slug}`,
    templateId: "grounding",
    parameterValues: {
      organization_name: "Test",
      language: "en",
      timezone: "UTC",
      extra_context: "",
    },
  });
}

describe("PRM consolidated endpoint", () => {
  it("publishes the deployment's issuer + the union of every oauth server's effective scopes", async () => {
    await createOAuth("a", null); // inherit default
    await createOAuth("b", ["mcp:admin"]); // explicit override
    await createStatic("c"); // excluded — static_bearer

    const res = await prmConsolidated();
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      resource: string;
      authorization_servers: string[];
      scopes_supported: string[];
      resource_documentation: Array<{ slug: string; scopes_supported: string[] }>;
    };

    expect(body.authorization_servers).toEqual([FAKE_ISSUER]);
    expect(body.scopes_supported.sort()).toEqual(["mcp:admin", "mcp:basic"]);
    const slugs = body.resource_documentation.map((d) => d.slug).sort();
    expect(slugs).toEqual(["a", "b"]);
    const a = body.resource_documentation.find((d) => d.slug === "a")!;
    const b = body.resource_documentation.find((d) => d.slug === "b")!;
    expect(a.scopes_supported).toEqual(["mcp:basic"]);
    expect(b.scopes_supported).toEqual(["mcp:admin"]);
  });

  it("returns 404 when OAUTH_ISSUER is unset", async () => {
    delete process.env.OAUTH_ISSUER;
    _resetConfigCache();
    const res = await prmConsolidated();
    expect(res.status).toBe(404);
  });
});

describe("PRM per-resource endpoint", () => {
  it("publishes the slug's effective scopes (inheriting server shows the resolved default)", async () => {
    const server = await createOAuth("inherits", null);
    const res = await prmPerSlug(new Request("http://x"), {
      params: Promise.resolve({ slug: server.slug }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { scopes_supported: string[] };
    expect(body.scopes_supported).toEqual(["mcp:basic"]);
  });

  it("publishes the slug's effective scopes (override server shows its explicit list)", async () => {
    const server = await createOAuth("override", ["mcp:admin", "mcp:readonly"]);
    const res = await prmPerSlug(new Request("http://x"), {
      params: Promise.resolve({ slug: server.slug }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { scopes_supported: string[] };
    expect(body.scopes_supported.sort()).toEqual(["mcp:admin", "mcp:readonly"]);
  });

  it("returns 404 for static_bearer servers", async () => {
    const server = await createStatic("static-only");
    const res = await prmPerSlug(new Request("http://x"), {
      params: Promise.resolve({ slug: server.slug }),
    });
    expect(res.status).toBe(404);
  });

  it("returns 404 for unknown slug", async () => {
    const res = await prmPerSlug(new Request("http://x"), {
      params: Promise.resolve({ slug: "no-such-slug" }),
    });
    expect(res.status).toBe(404);
  });
});
