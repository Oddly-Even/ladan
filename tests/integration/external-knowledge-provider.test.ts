/**
 * External-knowledge-provider provisioning (the Eneo "external knowledge server"
 * integration, where Eneo is the MCP client and Ladan the server). Verifies the
 * provisioning REST surface end-to-end:
 *
 *   - `POST /api/collections` with a provisioning bearer creates a collection +
 *     a live MCP block (endpoint + per-collection token);
 *   - the returned token authorizes the universal endpoint and the endpoint
 *     exposes a retrieval tool (`search_knowledge`) — the conformance bar Eneo
 *     checks immediately after create;
 *   - the token is clamped to its own collection (per-collection isolation via
 *     the api_key collection ceiling), even though the endpoint is shared;
 *   - auth: an invalid bearer → 401, a valid non-provisioning key → 403,
 *     a missing header → 401;
 *   - `GET /api/collections/{slug}/mcp` returns a working block and rotates the
 *     token (the old one stops resolving).
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import {
  apiKeyHasAccessToMcp,
  createApiKey,
  resolveApiKey,
  resolveApiKeyCeiling,
} from "@/lib/auth/api-keys";
import { resolveProvisioningBearer } from "@/lib/auth/provisioning";
import { createMcpServerInstance } from "@/lib/mcp/server";
import { loadMcpServerBySlug } from "@/lib/mcp/mcp-servers";
import { closeQueueConnections } from "@/lib/queue/queues";
import { listResourceTagsById } from "@/lib/resource-tags";
import { apiKey } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { POST } from "@/app/api/collections/route";
import { GET, PATCH } from "@/app/api/collections/[slug]/mcp/route";
import "@/mcp-templates";

const DIM = 1536;

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, api_key, api_key_mcp_server, api_key_collection, collection, collection_embedding_model, embedding_model, embedding_cache, provider_credential RESTART IDENTITY CASCADE`,
  );
});

async function makeDefaultEmbeddingModel() {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "EKP test",
    apiKey: "sk-test-XXXX",
  });
  // First model auto-claims the default slot — provisioning sends name-only, so
  // it relies on the deployment default.
  return createEmbeddingModel({
    name: "Test embedding model",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
}

async function mintProvisioningKey() {
  const key = await createApiKey({
    name: "Eneo provisioning key",
    scopeKind: "restricted",
    provisioning: true,
    apiAccess: false,
  });
  return key.cleartext;
}

function postRequest(bearer: string | null, body: unknown): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  return new Request("http://localhost:3001/api/collections", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

async function provision(bearer: string, name: string) {
  const res = await POST(postRequest(bearer, { name }));
  return { res, body: (await res.json()) as Record<string, unknown> };
}

/** Slug at the tail of an `…/mcp/{slug}` endpoint URL. */
function slugOf(endpoint: string): string {
  return endpoint.split("/mcp/")[1]!;
}

/** Tool names the endpoint exposes to a caller bearing `token`. */
async function toolNamesFor(endpoint: string, token: string): Promise<string[]> {
  const resolved = await resolveApiKey(token);
  if (!resolved) throw new Error("token did not resolve");
  const server = await loadMcpServerBySlug(slugOf(endpoint));
  if (!server) throw new Error("endpoint not found");
  const keyCeiling = await resolveApiKeyCeiling(resolved.apiKeyId);
  const instance = await createMcpServerInstance({
    mcpServerId: server.id,
    ctx: {
      mcpServerId: server.id,
      mcpServerSlug: server.slug,
      publicBaseUrl: "http://localhost:3001",
      caller: null,
    },
    access: { apiKeyId: resolved.apiKeyId, identity: null, keyCeiling },
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await instance.connect(serverTransport);
  const client = new Client({ name: "ekp-test", version: "1.0.0" });
  await client.connect(clientTransport);
  try {
    return (await client.listTools()).tools.map((t) => t.name);
  } finally {
    await client.close();
  }
}

describe("external knowledge provider — POST /api/collections (provisioning bearer)", () => {
  it("provisions a collection and returns a live, usable MCP block", async () => {
    await makeDefaultEmbeddingModel();
    const bearer = await mintProvisioningKey();

    const { res, body } = await provision(bearer, "Eneo Handbook");
    expect(res.status).toBe(201);
    expect(typeof body.id).toBe("string");
    expect(typeof body.slug).toBe("string");
    const mcp = body.mcp as { endpoint: string; token: string };
    expect(mcp.endpoint).toContain("/mcp/");
    expect(mcp.token).toBeTruthy();

    // The token is a per-collection knowledge key, not itself a provisioning key.
    const resolved = await resolveApiKey(mcp.token);
    expect(resolved?.provisioning).toBe(false);
    const endpoint = await loadMcpServerBySlug(slugOf(mcp.endpoint));
    expect(endpoint?.kind).toBe("universal");
    expect(await apiKeyHasAccessToMcp(resolved!.apiKeyId, endpoint!.id)).toBe(true);

    // Conformance: the endpoint is live and exposes a retrieval tool + the
    // durable ingest tool (the token grants knowledge + ingest).
    const names = await toolNamesFor(mcp.endpoint, mcp.token);
    expect(names).toContain("search_knowledge");
    expect(names).toContain("ingest_documents");
  });

  it("clamps each token to its own collection (per-collection isolation)", async () => {
    await makeDefaultEmbeddingModel();
    const bearer = await mintProvisioningKey();

    const a = await provision(bearer, "Alpha");
    const b = await provision(bearer, "Beta");

    const tokenA = (a.body.mcp as { token: string }).token;
    const tokenB = (b.body.mcp as { token: string }).token;
    const ceilingA = await resolveApiKeyCeiling((await resolveApiKey(tokenA))!.apiKeyId);
    const ceilingB = await resolveApiKeyCeiling((await resolveApiKey(tokenB))!.apiKeyId);

    expect(ceilingA.collectionIds).toEqual([a.body.id]);
    expect(ceilingB.collectionIds).toEqual([b.body.id]);
    expect(ceilingA.collectionIds).not.toEqual(ceilingB.collectionIds);
  });

  it("rejects an invalid bearer (401) and a non-provisioning key (403)", async () => {
    await makeDefaultEmbeddingModel();

    const bad = await POST(postRequest("not-a-real-bearer-string-padding", { name: "X" }));
    expect(bad.status).toBe(401);

    const plain = await createApiKey({ name: "plain", scopeKind: "all" });
    const forbidden = await POST(postRequest(plain.cleartext, { name: "X" }));
    expect(forbidden.status).toBe(403);
  });

  it("resolveProvisioningBearer rejects a missing Authorization header with 401", async () => {
    const auth = await resolveProvisioningBearer(
      new Request("http://localhost:3001/api/collections", { method: "POST" }),
    );
    expect(auth.denied?.status).toBe(401);
  });
});

describe("external knowledge provider — GET /api/collections/{slug}/mcp", () => {
  it("returns a working block and rotates the token (the old one stops resolving)", async () => {
    await makeDefaultEmbeddingModel();
    const bearer = await mintProvisioningKey();

    const created = await provision(bearer, "Recover Me");
    const slug = created.body.slug as string;
    const firstToken = (created.body.mcp as { token: string }).token;

    const res = await GET(
      new Request(`http://localhost:3001/api/collections/${slug}/mcp`, {
        headers: { authorization: `Bearer ${bearer}` },
      }),
      { params: Promise.resolve({ slug }) },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { id: string; slug: string; mcp: { token: string } };
    expect(body.slug).toBe(slug);
    expect(body.mcp.token).toBeTruthy();

    // Rotation: the create-time token no longer resolves; the recovered one does.
    expect(await resolveApiKey(firstToken)).toBeNull();
    expect(await resolveApiKey(body.mcp.token)).not.toBeNull();
  });

  it("404s an unknown slug", async () => {
    const bearer = await mintProvisioningKey();
    const res = await GET(
      new Request("http://localhost:3001/api/collections/nope/mcp", {
        headers: { authorization: `Bearer ${bearer}` },
      }),
      { params: Promise.resolve({ slug: "nope" }) },
    );
    expect(res.status).toBe(404);
  });
});

/** Resolve a provisioning-minted token to its api_key row + tags. */
async function grantFor(token: string) {
  const resolved = await resolveApiKey(token);
  const [row] = await db
    .select({ id: apiKey.id, origin: apiKey.origin, groupLabel: apiKey.groupLabel })
    .from(apiKey)
    .where(eq(apiKey.id, resolved!.apiKeyId));
  const tags = await listResourceTagsById("api_key", row!.id);
  return { ...row!, tags: tags.map((t) => t.label) };
}

function patchRequest(bearer: string | null, body: unknown): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  return new Request("http://localhost:3001/api/collections/x/mcp", {
    method: "PATCH",
    headers,
    body: JSON.stringify(body),
  });
}

describe("external knowledge provider — grouping (origin/group/tags + PATCH regroup)", () => {
  it("stamps the minted grant with origin/group/tags from the create body", async () => {
    await makeDefaultEmbeddingModel();
    const bearer = await mintProvisioningKey();

    const res = await POST(
      postRequest(bearer, {
        name: "Sales 2024 (Excel)",
        group: "Sales 2024 assistant",
        tags: ["excel", "sales"],
        origin: "eneo",
      }),
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as { mcp: { token: string } };
    const grant = await grantFor(body.mcp.token);
    expect(grant.origin).toBe("eneo");
    expect(grant.groupLabel).toBe("Sales 2024 assistant");
    expect(grant.tags.sort()).toEqual(["excel", "sales"]);
  });

  it("defaults origin to 'external-knowledge' when the body omits it", async () => {
    await makeDefaultEmbeddingModel();
    const bearer = await mintProvisioningKey();
    const { body } = await provision(bearer, "Plain");
    const grant = await grantFor((body.mcp as { token: string }).token);
    expect(grant.origin).toBe("external-knowledge");
    expect(grant.groupLabel).toBeNull();
  });

  it("PATCH re-groups + re-tags an existing grant without re-minting it", async () => {
    await makeDefaultEmbeddingModel();
    const bearer = await mintProvisioningKey();
    const { body } = await provision(bearer, "Regroup Me");
    const slug = body.slug as string;
    const token = (body.mcp as { token: string }).token;

    const res = await PATCH(patchRequest(bearer, { group: "New space", tags: ["q3"] }), {
      params: Promise.resolve({ slug }),
    });
    expect(res.status).toBe(200);

    // Same token still resolves (no re-mint); grouping + tags updated.
    const grant = await grantFor(token);
    expect(grant.groupLabel).toBe("New space");
    expect(grant.tags).toEqual(["q3"]);
  });

  it("PATCH 404s an unknown slug", async () => {
    const bearer = await mintProvisioningKey();
    const res = await PATCH(patchRequest(bearer, { group: "X" }), {
      params: Promise.resolve({ slug: "nope" }),
    });
    expect(res.status).toBe(404);
  });
});
