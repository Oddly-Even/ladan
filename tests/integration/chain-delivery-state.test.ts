/**
 * The chain data layer behind Översikt's kedjeremsa and the collection page's
 * delivery chip (`src/lib/chain/`):
 *
 *   - `listGrantsReachingCollection` includes unrestricted grants (empty
 *     ceiling ⇒ reaches every collection) — the gap the older
 *     `listApiKeysForCollection` deliberately leaves;
 *   - `resolveDeliveryStatuses` folds binding + chat endpoint + drift into
 *     waiting / active / outOfSync;
 *   - `resolveCollectionDeliveryState` folds act-on-worst per collection;
 *   - `hasAnyActiveDelivery` backs the sidebar warning dot;
 *   - `loadInstanceChainState.firstBroken` walks the chain in product order;
 *   - `computeDriftForBindings` batches the same stale rule the per-grant
 *     drift command applies.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCompletionModel } from "@/lib/providers/completion-models";
import { createCollection } from "@/lib/providers/collections";
import {
  createApiKey,
  listGrantsReachingCollection,
  loadApiKeyWithScope,
  revokeApiKey,
  type ApiKeyWithScope,
} from "@/lib/auth/api-keys";
import { recordBinding } from "@/lib/grants/target-bindings";
import {
  computeDriftForBindings,
  computeProvisionFingerprint,
} from "@/lib/grants/provision-fingerprint";
import {
  createCompletionEndpoint,
  updateCompletionEndpointBySlug,
} from "@/lib/completion-endpoints/store";
import {
  hasAnyActiveDelivery,
  listUndeliveredCollections,
  resolveCollectionDeliveryState,
  resolveDeliveryStatuses,
} from "@/lib/chain/delivery-status";
import { loadInstanceChainState } from "@/lib/chain/chain-state";
import type { SourceHealthOverview } from "@/lib/health/source-overview";
import { closeQueueConnections } from "@/lib/queue/queues";
import "@/mcp-templates";

const DIM = 1536;

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE completion_endpoint, grant_target_binding, mcp_server, api_key, api_key_collection, collection, embedding_model, embedding_cache, completion_model, provider_credential RESTART IDENTITY CASCADE`,
  );
});

async function fixtures() {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "Chain test",
    apiKey: "sk-test-XXXX",
  });
  const model = await createEmbeddingModel({
    name: "Embed",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
  const a = await createCollection({ slug: "kb-a", name: "A", embeddingModelId: model.id });
  const b = await createCollection({ slug: "kb-b", name: "B", embeddingModelId: model.id });
  return { cred, a, b };
}

/** Synthetic source-health overview so instance chain tests skip real sources. */
function healthWith(all: number): SourceHealthOverview {
  return {
    counts: { all, fresh: all, overdue: 0, failed: 0, running: 0 },
    attention: [],
    all: [],
  };
}

async function scoped(apiKeyId: string): Promise<ApiKeyWithScope> {
  const grant = await loadApiKeyWithScope(apiKeyId);
  if (!grant) throw new Error(`grant ${apiKeyId} not found`);
  return grant;
}

async function bindToEneo(apiKeyId: string, opts?: { fingerprint?: string | null }) {
  return recordBinding({
    apiKeyId,
    targetType: "eneo",
    connectionId: "22222222-2222-2222-2222-222222222222",
    targetRef: "space-1",
    toolServerUrls: [],
    modelCreated: false,
    provisionedFingerprint:
      opts && "fingerprint" in opts
        ? opts.fingerprint
        : await computeProvisionFingerprint(apiKeyId, "eneo"),
  });
}

describe("listGrantsReachingCollection", () => {
  it("includes explicit-ceiling and unrestricted grants, excludes others and revoked", async () => {
    const { a, b } = await fixtures();
    const scopedToA = await createApiKey({ name: "Scoped A", collectionIds: [a.id] });
    const unrestricted = await createApiKey({ name: "Unrestricted" });
    const scopedToB = await createApiKey({ name: "Scoped B", collectionIds: [b.id] });
    const revoked = await createApiKey({ name: "Revoked", collectionIds: [a.id] });
    await revokeApiKey(revoked.id);

    const reaching = (await listGrantsReachingCollection(a.id)).map((g) => g.id).sort();
    expect(reaching).toEqual([scopedToA.id, unrestricted.id].sort());
    expect(reaching).not.toContain(scopedToB.id);
    expect(reaching).not.toContain(revoked.id);
  });
});

describe("resolveDeliveryStatuses", () => {
  it("no binding and no chat endpoint ⇒ waiting", async () => {
    const { a } = await fixtures();
    const grant = await createApiKey({ name: "Bare", collectionIds: [a.id] });
    const { statuses } = await resolveDeliveryStatuses([await scoped(grant.id)]);
    expect(statuses).toHaveLength(1);
    expect(statuses[0]?.state).toBe("waiting");
    expect(statuses[0]?.deliveries).toEqual([]);
  });

  it("binding with a matching fingerprint ⇒ active; null stored fingerprint ⇒ outOfSync", async () => {
    const { a } = await fixtures();
    const fresh = await createApiKey({ name: "Fresh", collectionIds: [a.id] });
    const stale = await createApiKey({ name: "Stale", collectionIds: [a.id] });
    await bindToEneo(fresh.id);
    await bindToEneo(stale.id, { fingerprint: null });

    const { statuses } = await resolveDeliveryStatuses([
      await scoped(fresh.id),
      await scoped(stale.id),
    ]);
    const byId = new Map(statuses.map((s) => [s.apiKeyId, s]));
    expect(byId.get(fresh.id)?.state).toBe("active");
    expect(byId.get(fresh.id)?.deliveries).toContainEqual(
      expect.objectContaining({ kind: "integration", targetType: "eneo" }),
    );
    expect(byId.get(stale.id)?.state).toBe("outOfSync");
  });

  it("an enabled chat endpoint serves its grant; a disabled one leaves it waiting", async () => {
    const { cred, a } = await fixtures();
    const completion = await createCompletionModel({
      name: "Chat model",
      providerCredentialId: cred.id,
      modelName: "gpt-test",
    });
    const ep = await createCompletionEndpoint({
      slug: "demo",
      name: "Demo chat",
      completionModelId: completion.id,
      collections: [a.id],
      capabilities: ["knowledge"],
    });

    const { statuses: enabled } = await resolveDeliveryStatuses([await scoped(ep.grantId)]);
    expect(enabled[0]?.state).toBe("active");
    expect(enabled[0]?.deliveries).toContainEqual(
      expect.objectContaining({ kind: "chat", slug: "demo" }),
    );

    await updateCompletionEndpointBySlug("demo", { enabled: false });
    const { statuses: disabled } = await resolveDeliveryStatuses([await scoped(ep.grantId)]);
    expect(disabled[0]?.state).toBe("waiting");
  });
});

describe("resolveCollectionDeliveryState (act-on-worst fold)", () => {
  it("walks notDelivered → waiting → active, and outOfSync beats active", async () => {
    const { a } = await fixtures();
    expect((await resolveCollectionDeliveryState(a.id)).state).toBe("notDelivered");

    const grant = await createApiKey({ name: "G", collectionIds: [a.id] });
    expect((await resolveCollectionDeliveryState(a.id)).state).toBe("waiting");

    await bindToEneo(grant.id);
    expect((await resolveCollectionDeliveryState(a.id)).state).toBe("active");

    // A second, drifted delivery to the same space wins the fold: act-on-worst.
    const drifted = await createApiKey({ name: "Drifted", collectionIds: [a.id] });
    await bindToEneo(drifted.id, { fingerprint: "not-the-current-fingerprint" });
    expect((await resolveCollectionDeliveryState(a.id)).state).toBe("outOfSync");
  });
});

describe("hasAnyActiveDelivery (sidebar warning dot)", () => {
  it("false while nothing serves; flips on a binding; ignores revoked grants", async () => {
    const { a } = await fixtures();
    expect(await hasAnyActiveDelivery()).toBe(false);

    const waiting = await createApiKey({ name: "Waiting", collectionIds: [a.id] });
    expect(await hasAnyActiveDelivery()).toBe(false);

    await bindToEneo(waiting.id);
    expect(await hasAnyActiveDelivery()).toBe(true);

    await revokeApiKey(waiting.id);
    expect(await hasAnyActiveDelivery()).toBe(false);
  });

  it("an enabled chat endpoint also counts as a live delivery", async () => {
    const { cred, a } = await fixtures();
    const completion = await createCompletionModel({
      name: "Chat model",
      providerCredentialId: cred.id,
      modelName: "gpt-test",
    });
    await createCompletionEndpoint({
      slug: "live",
      name: "Live chat",
      completionModelId: completion.id,
      collections: [a.id],
      capabilities: ["knowledge"],
    });
    expect(await hasAnyActiveDelivery()).toBe(true);
    await updateCompletionEndpointBySlug("live", { enabled: false });
    expect(await hasAnyActiveDelivery()).toBe(false);
  });
});

describe("loadInstanceChainState.firstBroken", () => {
  it("walks the chain in product order as each link is added", async () => {
    // Empty instance (synthetic zero sources): the chain breaks at the start.
    expect((await loadInstanceChainState({ sourceHealth: healthWith(0) })).firstBroken).toBe(
      "sources",
    );
    // Sources but no spaces.
    expect((await loadInstanceChainState({ sourceHealth: healthWith(1) })).firstBroken).toBe(
      "spaces",
    );

    const { a } = await fixtures();
    void a;
    expect((await loadInstanceChainState({ sourceHealth: healthWith(1) })).firstBroken).toBe(
      "deliveries",
    );

    const grant = await createApiKey({ name: "G", collectionIds: [a.id] });
    const waiting = await loadInstanceChainState({ sourceHealth: healthWith(1) });
    expect(waiting.firstBroken).toBe("tools");
    expect(waiting.deliveries).toMatchObject({ total: 1, waiting: 1, active: 0 });

    await bindToEneo(grant.id);
    const complete = await loadInstanceChainState({ sourceHealth: healthWith(1) });
    expect(complete.firstBroken).toBeNull();
    expect(complete.deliveries).toMatchObject({ total: 1, active: 1, outOfSync: 0 });
  });
});

describe("listUndeliveredCollections", () => {
  it("lists collections nothing reaches; an unrestricted grant reaches everything", async () => {
    const { a, b } = await fixtures();
    expect((await listUndeliveredCollections()).map((c) => c.slug).sort()).toEqual([
      "kb-a",
      "kb-b",
    ]);

    await createApiKey({ name: "Scoped A", collectionIds: [a.id] });
    expect((await listUndeliveredCollections()).map((c) => c.slug)).toEqual(["kb-b"]);
    void b;

    await createApiKey({ name: "Unrestricted" });
    expect(await listUndeliveredCollections()).toEqual([]);
  });

  it("a revoked grant does not deliver", async () => {
    const { a } = await fixtures();
    const g = await createApiKey({ name: "Gone", collectionIds: [a.id] });
    await revokeApiKey(g.id);
    expect((await listUndeliveredCollections()).map((c) => c.slug).sort()).toEqual([
      "kb-a",
      "kb-b",
    ]);
  });
});

describe("computeDriftForBindings", () => {
  it("matches the per-grant stale rule across a batch", async () => {
    const { a } = await fixtures();
    const fresh = await createApiKey({ name: "Fresh", collectionIds: [a.id] });
    const drifted = await createApiKey({ name: "Drifted", collectionIds: [a.id] });
    const preFingerprint = await createApiKey({ name: "Legacy", collectionIds: [a.id] });
    const freshBinding = await bindToEneo(fresh.id);
    const driftedBinding = await bindToEneo(drifted.id, { fingerprint: "old-value" });
    const legacyBinding = await bindToEneo(preFingerprint.id, { fingerprint: null });

    const drift = await computeDriftForBindings([freshBinding, driftedBinding, legacyBinding]);
    expect(drift.get(fresh.id)).toBe(false);
    expect(drift.get(drifted.id)).toBe(true);
    expect(drift.get(preFingerprint.id)).toBe(true);
  });
});
