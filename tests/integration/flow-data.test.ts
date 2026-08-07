/**
 * Flöde's data projection (`loadServiceMap`) is readable by every operator role
 * (viewer included), so it must ship names and connectivity ONLY — never
 * bearers, token previews, or provider config. These tests pin the projected
 * shapes down to their exact key sets, and the orphan half — the page's unique
 * job — down to its membership rules.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createDatasetSourceForCollection } from "@/lib/data-sources/data-sources";
import { createApiKey } from "@/lib/auth/api-keys";
import { makeAuthzContext } from "@/lib/auth/authz-context";
import { abilityForRole } from "@/lib/auth/rbac";
import {
  attachServiceChannelCommand,
  attachServiceCollectionCommand,
  createServiceCommand,
} from "@/lib/commands/services";
import { loadServiceMap } from "@/lib/chain/flow-data";
import { closeQueueConnections } from "@/lib/queue/queues";

const admin = () =>
  makeAuthzContext({
    actorKind: "operator",
    actorRef: "flow-admin",
    ability: abilityForRole("admin"),
  });

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE service, service_collection, service_channel, api_key, api_key_collection, mcp_server, collection, embedding_model, embedding_cache, provider_credential, crawl_source, crawl_run, data_source, source_document, chunk, uploaded_file, grant_target_binding RESTART IDENTITY CASCADE`,
  );
});

async function seedSpace(slug: string, name: string) {
  const cred = await createProviderCredential({
    kind: "openai",
    label: `flow-cred-${slug}`,
    apiKey: "sk-test-flow-XXXX",
  });
  const model = await createEmbeddingModel({
    name: `flow-model-${slug}`,
    providerCredentialId: cred.id,
    modelName: "fake-embed-1536",
    dim: 1536,
  });
  return createCollection({ slug, name, embeddingModelId: model.id });
}

describe("loadServiceMap", () => {
  it("projects a service's chain as names + connectivity only", async () => {
    const space = await seedSpace("flow-space", "Flow Space");
    await createDatasetSourceForCollection("flow-space", {
      name: "Kolada KPIs",
      config: { provider: "kolada", secretish: "should-never-surface" },
    });
    const grant = await createApiKey({
      name: "Flow channel",
      collectionIds: [space.id],
      capabilities: ["knowledge"],
    });
    await createServiceCommand(admin(), { slug: "flow-svc", name: "Flow Service" });
    await attachServiceCollectionCommand(admin(), "flow-svc", { collectionId: space.id });
    await attachServiceChannelCommand(admin(), "flow-svc", {
      apiKeyId: grant.id,
      mode: "direct_mcp",
    });

    const data = await loadServiceMap();

    const service = data.services.find((s) => s.slug === "flow-svc");
    expect(service).toBeDefined();
    expect(Object.keys(service!).sort()).toEqual([
      "behavior",
      "channels",
      "id",
      "inputPaths",
      "name",
      "slug",
      "spaces",
      "state",
    ]);
    expect(service!.spaces).toEqual([
      { id: space.id, slug: "flow-space", name: "Flow Space", sourceCount: 1 },
    ]);

    const channel = service!.channels[0]!;
    expect(Object.keys(channel).sort()).toEqual(["destination", "id", "label", "mode", "revoked"]);
    // A direct-MCP channel's destination is its own derived runtime endpoint —
    // the case the old four-lane board could not draw at all.
    expect(channel.destination).toEqual({
      kind: "runtime",
      channelRef: expect.any(String),
    });

    // Nothing anywhere in the payload may look like a bearer or provider config.
    expect(JSON.stringify(data)).not.toContain("sk-test-flow");
    expect(JSON.stringify(data)).not.toContain("should-never-surface");
  });

  it("counts real sources per space, never the manual_upload container", async () => {
    const space = await seedSpace("upload-space", "Upload Space");
    await createDatasetSourceForCollection("upload-space", {
      name: "One dataset",
      config: { provider: "kolada" },
    });
    // The container row every space gets for uploads is excluded everywhere
    // else, so it must not inflate the count here either.
    await db.execute(
      sql`INSERT INTO data_source (collection_id, kind, slug, name)
          VALUES (${space.id}, 'manual_upload', 'manual-uploads', 'Manual uploads')`,
    );

    const data = await loadServiceMap();
    const orphan = data.orphans.spaces.find((s) => s.slug === "upload-space");
    expect(orphan?.sourceCount).toBe(1);
  });

  it("lists spaces, grants, and revocation state on the orphan side", async () => {
    const attached = await seedSpace("attached-space", "Attached Space");
    const loose = await seedSpace("loose-space", "Loose Space");
    const channelGrant = await createApiKey({
      name: "Owned grant",
      collectionIds: [attached.id],
      capabilities: ["knowledge"],
    });
    await createApiKey({ name: "Standalone grant", collectionIds: [loose.id] });
    const revoked = await createApiKey({ name: "Doomed grant" });
    await db.execute(sql`UPDATE api_key SET revoked_at = now() WHERE id = ${revoked.id}`);

    await createServiceCommand(admin(), { slug: "owner", name: "Owner" });
    await attachServiceCollectionCommand(admin(), "owner", { collectionId: attached.id });
    await attachServiceChannelCommand(admin(), "owner", {
      apiKeyId: channelGrant.id,
      mode: "direct_mcp",
    });

    const data = await loadServiceMap();

    // A space a service declares is not an orphan; one nothing declares is.
    expect(data.orphans.spaces.map((s) => s.slug)).toEqual(["loose-space"]);
    // A service channel's grant is not an orphan; a standalone one is.
    expect(data.orphans.grants.map((g) => g.name)).toEqual(["Standalone grant"]);
    // Revoked grants are gone from both halves.
    expect(data.orphans.grants.find((g) => g.name === "Doomed grant")).toBeUndefined();
    expect(data.empty).toBe(false);
  });

  it("reports an instance with no services as empty", async () => {
    const data = await loadServiceMap();
    expect(data.services).toEqual([]);
    expect(data.empty).toBe(true);
  });
});
