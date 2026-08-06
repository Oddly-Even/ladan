/**
 * Surfaces enforcement — WHERE a grant's bearer is valid. A grant carries a
 * `surfaces` set instead of per-server scope rows:
 *
 *   - `mcp`-surface bearers authorize on ANY `api_key`-mode endpoint (the
 *     grant's collection/capability ceiling narrows what they see there);
 *   - `rest`-only bearers are rejected on `/mcp/{slug}` with
 *     403/insufficient_scope (a recognised key, the wrong surface).
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { seedCollectionWithEndpoint as createCollectionWithPairedMcp } from "../helpers/seed-collection";
import { createMcpServerFromTemplate, resolveMcpServerForRequest } from "@/lib/mcp/mcp-servers";
import { createApiKey } from "@/lib/auth/api-keys";
import { closeQueueConnections } from "@/lib/queue/queues";
import "@/mcp-templates";

const DIM = 1536;

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, api_key, collection, embedding_model, embedding_cache, provider_credential RESTART IDENTITY CASCADE`,
  );
});

function mcpRequest(slug: string, token: string): Request {
  return new Request(`http://localhost/mcp/${slug}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" },
  });
}

async function makeUniversalEndpointSlug(): Promise<string> {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "Surfaces test",
    apiKey: "sk-test-XXXX",
  });
  const model = await createEmbeddingModel({
    name: "Test embedding model",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
  const { mcpServer } = await createCollectionWithPairedMcp({
    slug: "surf-a",
    name: "Surfaces A",
    embeddingModelId: model.id,
  });
  return mcpServer.slug;
}

describe("surfaces enforcement on /mcp/{slug}", () => {
  it("an mcp-surface grant authorizes on any api_key endpoint — universal and template alike", async () => {
    const universalSlug = await makeUniversalEndpointSlug();
    await createMcpServerFromTemplate({
      slug: "surf-mgmt",
      name: "Management",
      templateId: "management",
      parameterValues: {},
      auth: { mode: "api_key" },
    });
    const key = await createApiKey({ name: "mcp only", surfaces: ["mcp"] });

    for (const slug of [universalSlug, "surf-mgmt"]) {
      const res = await resolveMcpServerForRequest(slug, mcpRequest(slug, key.cleartext));
      expect(res.ok).toBe(true);
      if (res.ok) expect(res.apiKeyId).not.toBeNull();
    }
  });

  it("a rest-only bearer is rejected with insufficient_scope", async () => {
    const slug = await makeUniversalEndpointSlug();
    const restOnly = await createApiKey({ name: "rest only", surfaces: ["rest"] });

    const res = await resolveMcpServerForRequest(slug, mcpRequest(slug, restOnly.cleartext));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("insufficient_scope");
  });
});

describe("surface validity at mint time", () => {
  it("an empty surface set is rejected", async () => {
    await expect(createApiKey({ name: "bad", surfaces: [] })).rejects.toThrow(/at least one/);
  });
});
