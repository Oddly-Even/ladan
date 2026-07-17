/**
 * Completion endpoints consume knowledge through a grant — the same access
 * object as every other consumer. Covers:
 *
 *   - create mints an Access-page-visible chat-surface grant (exclusive
 *     `chat`; collection + capability ceiling from the form);
 *   - the chat tool surface is built from the grant: ONE virtual surface over
 *     the ceiling's collections (models resolved per collection at query
 *     time), with the capability ceiling clamping the ToolSet;
 *   - update reconciles the grant's scope + name; delete removes the grant;
 *   - the chat bearer is rejected on the wire (`chat` is internal-only) and
 *     privileged capabilities are rejected at the store.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { _resetConfigCache } from "@/lib/config";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCompletionModel } from "@/lib/providers/completion-models";
import { createCollection } from "@/lib/providers/collections";
import { loadApiKeyWithScope } from "@/lib/auth/api-keys";
import {
  createCompletionEndpoint,
  deleteCompletionEndpointBySlug,
  resolveCompletionEndpointBySlug,
  updateCompletionEndpointBySlug,
} from "@/lib/completion-endpoints/store";
import { buildEndpointChatToolSurface } from "@/lib/completion-endpoints/chat-runner";
import { closeQueueConnections } from "@/lib/queue/queues";
import "@/mcp-templates";

const DIM = 1536;

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE completion_endpoint, mcp_server, api_key, api_key_collection, collection, embedding_model, embedding_cache, completion_model, provider_credential RESTART IDENTITY CASCADE`,
  );
});

async function fixtures() {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "Chat-grant test",
    apiKey: "sk-test-XXXX",
  });
  const modelA = await createEmbeddingModel({
    name: "Embed A",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
  const modelB = await createEmbeddingModel({
    name: "Embed B",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-large",
    dim: DIM,
  });
  const completion = await createCompletionModel({
    name: "Chat model",
    providerCredentialId: cred.id,
    modelName: "gpt-test",
  });
  const a = await createCollection({ slug: "kb-a", name: "A", embeddingModelId: modelA.id });
  const b = await createCollection({ slug: "kb-b", name: "B", embeddingModelId: modelB.id });
  return { completion, a, b };
}

describe("completion endpoints scope chat through a grant", () => {
  it("create mints an exclusive chat-surface grant carrying the form's ceiling", async () => {
    const { completion, a } = await fixtures();
    const ep = await createCompletionEndpoint({
      slug: "demo",
      name: "Demo chat",
      completionModelId: completion.id,
      collections: [a.id],
      capabilities: ["knowledge"],
    });
    expect(ep.collectionIds).toEqual([a.id]);
    expect(ep.capabilities).toEqual(["knowledge"]);

    const resolved = await resolveCompletionEndpointBySlug("demo");
    const grant = await loadApiKeyWithScope(resolved!.grantId);
    expect(grant).not.toBeNull();
    expect(grant!.surfaces).toEqual(["chat"]);
    expect(grant!.collectionIds).toEqual([a.id]);
    expect(grant!.capabilities).toEqual(["knowledge"]);
    expect(grant!.origin).toBe("completion-endpoint");
  });

  it("builds ONE tool surface from the grant, capability-clamped, across models", async () => {
    const { completion, a, b } = await fixtures();
    await createCompletionEndpoint({
      slug: "wide",
      name: "Wide chat",
      completionModelId: completion.id,
      // Spans two embedding models → still ONE surface, one search_knowledge
      // (search groups the collections by model at query time).
      collections: [a.id, b.id],
      capabilities: ["knowledge"],
    });
    const resolved = await resolveCompletionEndpointBySlug("wide");
    const surface = await buildEndpointChatToolSurface({
      grantId: resolved!.grantId,
      endpointModels: resolved!.row,
      sessionId: "test-session",
      locale: "en",
    });
    try {
      const names = Object.keys(surface.tools).sort();
      expect(names.filter((n) => n === "search_knowledge")).toHaveLength(1);
      // The knowledge-only capability ceiling clamps the set: no
      // feeds/file-workbench tools survive.
      expect(names.some((n) => n.includes("search_feeds"))).toBe(false);
      expect(names.some((n) => n.includes("ingest"))).toBe(false);
    } finally {
      await surface.closeAll();
    }
  });

  it("a single-collection ceiling gets the same single surface", async () => {
    const { completion, a } = await fixtures();
    await createCompletionEndpoint({
      slug: "narrow",
      name: "Narrow chat",
      completionModelId: completion.id,
      collections: [a.id],
    });
    const resolved = await resolveCompletionEndpointBySlug("narrow");
    const surface = await buildEndpointChatToolSurface({
      grantId: resolved!.grantId,
      endpointModels: resolved!.row,
      sessionId: "test-session",
      locale: "en",
    });
    try {
      const searches = Object.keys(surface.tools).filter((n) => n === "search_knowledge");
      expect(searches).toHaveLength(1);
    } finally {
      await surface.closeAll();
    }
  });

  it("update reconciles the grant; delete removes it", async () => {
    const { completion, a, b } = await fixtures();
    await createCompletionEndpoint({
      slug: "lifecycle",
      name: "Lifecycle chat",
      completionModelId: completion.id,
      collections: [a.id],
    });
    const updated = await updateCompletionEndpointBySlug("lifecycle", {
      name: "Renamed chat",
      collections: [b.id],
      capabilities: ["knowledge", "feeds"],
    });
    expect(updated!.collectionIds).toEqual([b.id]);
    expect(updated!.capabilities).toEqual(["knowledge", "feeds"]);

    const resolved = await resolveCompletionEndpointBySlug("lifecycle");
    const grant = await loadApiKeyWithScope(resolved!.grantId);
    expect(grant!.name).toBe("Chat endpoint — Renamed chat");
    expect(grant!.collectionIds).toEqual([b.id]);

    const del = await deleteCompletionEndpointBySlug("lifecycle");
    expect(del.found).toBe(true);
    expect(await loadApiKeyWithScope(resolved!.grantId)).toBeNull();
  });

  it("rolls back endpoint deletion when grant deletion fails", async () => {
    const { completion, a } = await fixtures();
    await createCompletionEndpoint({
      slug: "rollback",
      name: "Rollback chat",
      completionModelId: completion.id,
      collections: [a.id],
    });
    const resolved = await resolveCompletionEndpointBySlug("rollback");

    await db.execute(sql`
      CREATE FUNCTION test_reject_api_key_delete() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'forced api key delete failure';
      END;
      $$ LANGUAGE plpgsql
    `);
    await db.execute(sql`
      CREATE TRIGGER test_reject_api_key_delete
      BEFORE DELETE ON api_key
      FOR EACH ROW EXECUTE FUNCTION test_reject_api_key_delete()
    `);
    try {
      await expect(deleteCompletionEndpointBySlug("rollback")).rejects.toThrow();
      expect(await resolveCompletionEndpointBySlug("rollback")).not.toBeNull();
      expect(await loadApiKeyWithScope(resolved!.grantId)).not.toBeNull();
    } finally {
      await db.execute(sql`DROP TRIGGER IF EXISTS test_reject_api_key_delete ON api_key`);
      await db.execute(sql`DROP FUNCTION IF EXISTS test_reject_api_key_delete()`);
    }
  });

  it("rejects privileged capabilities — a public chat never carries a control plane", async () => {
    const { completion } = await fixtures();
    await expect(
      createCompletionEndpoint({
        slug: "evil",
        name: "Evil chat",
        completionModelId: completion.id,
        // Cast past the input type on purpose: the store re-validates.
        capabilities: ["management" as never],
      }),
    ).rejects.toThrow(/privileged/);
  });

  it("turnstile opt-in requires the deployment-wide TURNSTILE_* env", async () => {
    const { completion } = await fixtures();
    const base = { name: "Guarded chat", completionModelId: completion.id };

    // Env unset (test default): enabling is refused at create and update.
    await expect(
      createCompletionEndpoint({ ...base, slug: "guarded", turnstileEnabled: true }),
    ).rejects.toThrow(/TURNSTILE_SITE_KEY/);
    const ep = await createCompletionEndpoint({ ...base, slug: "guarded" });
    expect(ep.turnstileEnabled).toBe(false);
    await expect(
      updateCompletionEndpointBySlug("guarded", { turnstileEnabled: true }),
    ).rejects.toThrow(/TURNSTILE_SITE_KEY/);

    try {
      vi.stubEnv("TURNSTILE_SITE_KEY", "0xsite");
      vi.stubEnv("TURNSTILE_SECRET_KEY", "0xsecret");
      _resetConfigCache();
      const updated = await updateCompletionEndpointBySlug("guarded", { turnstileEnabled: true });
      expect(updated?.turnstileEnabled).toBe(true);
    } finally {
      vi.unstubAllEnvs();
      _resetConfigCache();
    }
  });
});
