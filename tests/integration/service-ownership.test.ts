/**
 * Service ownership — the enforcement side of the service aggregate:
 *
 *   1. Relation maps: grant → owning service and collection → consuming
 *      services (batched, deduped, archived refs kept visible).
 *   2. Generic grant mutations (scope, widen, rotate, revoke, delete,
 *      provisioning) are REJECTED for service-owned channels with the stable
 *      GRANT_SERVICE_OWNED code; the end-user (ABAC) mapping stays editable
 *      through its dedicated command.
 *   3. Channel rotation is mode-aware: direct MCP returns a fresh one-time
 *      bearer; a completion-chat channel has nothing to rotate; a provisioned
 *      STANDALONE grant must sync instead of raw-rotating.
 *   4. Mode-aware unpublish: a completion-chat channel deletes the endpoint
 *      AND its grant as one operation (no disabled endpoint over a revoked
 *      grant).
 *   5. Destructive blockers: collection deletion while service-attached,
 *      completion-endpoint scope/delete while it is a service channel, and
 *      connection deletion while grant bindings remain.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { apiKey, auditLog, completionEndpoint, serviceChannel } from "@/lib/db/schema";
import { makeAuthzContext, type AuthzContext } from "@/lib/auth/authz-context";
import { abilityForRole } from "@/lib/auth/rbac";
import { createApiKey, loadApiKeyWithScope } from "@/lib/auth/api-keys";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCompletionModel } from "@/lib/providers/completion-models";
import { createCollection } from "@/lib/providers/collections";
import { createCompletionEndpoint } from "@/lib/completion-endpoints/store";
import { recordBinding } from "@/lib/grants/target-bindings";
import { createConnection } from "@/lib/eneo/connection";
import { mapServicesByCollectionIds, mapServicesByGrantIds } from "@/lib/services/relations";
import { ServiceCommandError } from "@/lib/services/errors";
import { loadServiceBySlug, updateService } from "@/lib/services/store";
import {
  deleteApiKeyCommand,
  revokeApiKeyCommand,
  rotateApiKeyCommand,
  setApiKeyAccessMappingCommand,
  setApiKeyScopeCommand,
  addApiKeyCollectionsCommand,
} from "@/lib/commands/api-keys";
import {
  provisionGrantToTargetCommand,
  syncGrantProvisioningCommand,
  unprovisionGrantFromTargetCommand,
} from "@/lib/commands/provisioning";
import { deleteCollectionCommand } from "@/lib/commands/collections";
import {
  deleteCompletionEndpointCommand,
  updateCompletionEndpointCommand,
} from "@/lib/commands/completion-endpoints";
import { deleteEneoConnectionCommand } from "@/lib/commands/eneo";
import {
  attachServiceChannelCommand,
  attachServiceCollectionCommand,
  createServiceCommand,
  detachServiceCollectionCommand,
  rotateServiceChannelCommand,
  unpublishServiceChannelCommand,
} from "@/lib/commands/services";
import { closeQueueConnections } from "@/lib/queue/queues";
// Side-effect: register templates (collection create pairs an MCP server).
import "@/mcp-templates";

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE service, service_collection, service_channel, grant_target_binding, completion_endpoint, eneo_connection, api_key, api_key_collection, mcp_server, collection, embedding_model, completion_model, provider_credential, audit_log RESTART IDENTITY CASCADE`,
  );
});

const admin = (): AuthzContext =>
  makeAuthzContext({
    actorKind: "operator",
    actorRef: "user-admin",
    ability: abilityForRole("admin"),
  });

async function seedCollections(): Promise<{ colA: string; colB: string }> {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "own-cred",
    apiKey: "sk-test-own-XXXX",
  });
  const model = await createEmbeddingModel({
    name: "own-model",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: 3,
  });
  const a = await createCollection({ slug: "kolada", name: "Kolada", embeddingModelId: model.id });
  const b = await createCollection({ slug: "docs", name: "Docs", embeddingModelId: model.id });
  return { colA: a.id, colB: b.id };
}

const SERVICE = {
  slug: "kolada-assistent",
  name: "Kolada-assistenten",
  purpose: "Svarar på analytikers frågor.",
  audience: "Analytiker",
};

/** Create a service with one declared collection and one direct-MCP channel. */
async function seedServiceWithChannel(colA: string): Promise<{ grantId: string }> {
  const grant = await createApiKey({
    name: "Kolada-kanal",
    collectionIds: [colA],
    capabilities: ["knowledge"],
  });
  await createServiceCommand(admin(), SERVICE);
  await attachServiceCollectionCommand(admin(), SERVICE.slug, { collectionId: colA });
  await attachServiceChannelCommand(admin(), SERVICE.slug, {
    apiKeyId: grant.id,
    mode: "direct_mcp",
  });
  return { grantId: grant.id };
}

const auditRows = (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action));

describe("service relation maps", () => {
  it("maps grants to their owning service and collections to consuming services", async () => {
    const { colA, colB } = await seedCollections();
    const { grantId } = await seedServiceWithChannel(colA);
    const standalone = await createApiKey({ name: "Fristående", collectionIds: [colB] });

    const byGrant = await mapServicesByGrantIds([grantId, standalone.id, grantId]);
    expect(byGrant.size).toBe(1);
    const ref = byGrant.get(grantId)!;
    expect(ref.slug).toBe(SERVICE.slug);
    expect(ref.mode).toBe("direct_mcp");
    expect(ref.archived).toBe(false);
    expect(byGrant.has(standalone.id)).toBe(false);

    const byCollection = await mapServicesByCollectionIds([colA, colB]);
    expect(byCollection.get(colA)).toHaveLength(1);
    expect(byCollection.get(colA)![0]!.name).toBe(SERVICE.name);
    expect(byCollection.has(colB)).toBe(false);
  });

  it("keeps archived services visible (with the archived flag) so nothing looks ownerless", async () => {
    const { colA } = await seedCollections();
    const { grantId } = await seedServiceWithChannel(colA);
    const [svc] = await db.execute<{ id: string }>(sql`SELECT id FROM service LIMIT 1`);
    await updateService(svc!.id, { archivedAt: new Date() });

    const byGrant = await mapServicesByGrantIds([grantId]);
    expect(byGrant.get(grantId)?.archived).toBe(true);
    const byCollection = await mapServicesByCollectionIds([colA]);
    expect(byCollection.get(colA)![0]!.archived).toBe(true);
  });

  it("dedupes and sorts multiple services sharing one collection", async () => {
    const { colA } = await seedCollections();
    await createServiceCommand(admin(), { ...SERVICE, slug: "b-tjanst", name: "Beta" });
    await createServiceCommand(admin(), { ...SERVICE, slug: "a-tjanst", name: "Alfa" });
    await attachServiceCollectionCommand(admin(), "b-tjanst", { collectionId: colA });
    await attachServiceCollectionCommand(admin(), "a-tjanst", { collectionId: colA });

    const byCollection = await mapServicesByCollectionIds([colA]);
    expect(byCollection.get(colA)!.map((s) => s.name)).toEqual(["Alfa", "Beta"]);
  });
});

describe("service channel mode compatibility", () => {
  it("rejects incompatible surfaces and delivery relationships before attachment", async () => {
    const { colA } = await seedCollections();
    await createServiceCommand(admin(), SERVICE);
    await attachServiceCollectionCommand(admin(), SERVICE.slug, { collectionId: colA });

    const expectMismatch = async (run: () => Promise<unknown>) => {
      const error = await run().then(
        () => null,
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(ServiceCommandError);
      expect((error as ServiceCommandError).code).toBe("CHANNEL_MODE_INCOMPATIBLE");
    };

    const restOnly = await createApiKey({
      name: "REST-only",
      surfaces: ["rest"],
      collectionIds: [colA],
      capabilities: ["knowledge"],
    });
    await expectMismatch(() =>
      attachServiceChannelCommand(admin(), SERVICE.slug, {
        apiKeyId: restOnly.id,
        mode: "direct_mcp",
      }),
    );

    const unbound = await createApiKey({
      name: "Unbound MCP",
      surfaces: ["mcp"],
      collectionIds: [colA],
      capabilities: ["knowledge"],
    });
    await expectMismatch(() =>
      attachServiceChannelCommand(admin(), SERVICE.slug, {
        apiKeyId: unbound.id,
        mode: "managed_integration",
      }),
    );

    const credential = await createProviderCredential({
      kind: "openai",
      label: "mode-matrix-chat",
      apiKey: "sk-test-mode-matrix-XXXX",
    });
    const completion = await createCompletionModel({
      name: "Mode matrix chat",
      providerCredentialId: credential.id,
      modelName: "gpt-test",
    });
    const endpoint = await createCompletionEndpoint({
      slug: "mode-matrix-chat",
      name: "Mode matrix chat",
      completionModelId: completion.id,
      collections: [colA],
      capabilities: ["knowledge"],
    });
    await expectMismatch(() =>
      attachServiceChannelCommand(admin(), SERVICE.slug, {
        apiKeyId: endpoint.grantId,
        mode: "direct_mcp",
      }),
    );

    await attachServiceChannelCommand(admin(), SERVICE.slug, {
      apiKeyId: endpoint.grantId,
      mode: "completion_chat",
    });

    const bound = await createApiKey({
      name: "Bound MCP",
      surfaces: ["mcp"],
      collectionIds: [colA],
      capabilities: ["knowledge"],
    });
    await recordBinding({
      apiKeyId: bound.id,
      targetType: "eneo",
      connectionId: "11111111-1111-1111-1111-111111111111",
      targetRef: "space-mode-matrix",
      toolServerUrls: [],
      modelCreated: false,
    });
    await attachServiceChannelCommand(admin(), SERVICE.slug, {
      apiKeyId: bound.id,
      mode: "managed_integration",
    });

    const detail = await loadServiceBySlug(SERVICE.slug);
    expect(detail?.channels.map((channel) => channel.mode).sort()).toEqual([
      "completion_chat",
      "managed_integration",
    ]);
  });
});

describe("generic grant mutations on service-owned channels", () => {
  it("rejects scope, widen, rotate, revoke, delete, and provisioning with GRANT_SERVICE_OWNED", async () => {
    const { colA, colB } = await seedCollections();
    const { grantId } = await seedServiceWithChannel(colA);

    const expectOwned = async (run: () => Promise<unknown>) => {
      const err = await run().then(
        () => null,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(ServiceCommandError);
      expect((err as ServiceCommandError).code).toBe("GRANT_SERVICE_OWNED");
      expect((err as ServiceCommandError).metadata.slug).toBe(SERVICE.slug);
    };

    await expectOwned(() =>
      setApiKeyScopeCommand(admin(), grantId, { surfaces: ["mcp"], collections: [colA, colB] }),
    );
    await expectOwned(() => addApiKeyCollectionsCommand(admin(), grantId, { collections: [colB] }));
    await expectOwned(() => rotateApiKeyCommand(admin(), grantId));
    await expectOwned(() => revokeApiKeyCommand(admin(), grantId));
    await expectOwned(() => deleteApiKeyCommand(admin(), grantId));
    await expectOwned(() =>
      provisionGrantToTargetCommand(admin(), {
        apiKeyId: grantId,
        target: {
          type: "eneo",
          connectionId: "00000000-0000-0000-0000-000000000000",
          space: { mode: "existing", spaceId: "s-1" },
        },
      }),
    );
    await expectOwned(() => unprovisionGrantFromTargetCommand(admin(), { apiKeyId: grantId }));
    await expectOwned(() => syncGrantProvisioningCommand(admin(), grantId));

    // The grant survived every rejected mutation.
    const grant = await loadApiKeyWithScope(grantId);
    expect(grant).not.toBeNull();
    expect(grant!.revokedAt).toBeNull();
    expect(grant!.collectionIds).toEqual([colA]);
  });

  it("keeps the end-user (ABAC) mapping editable through the dedicated command", async () => {
    const { colA } = await seedCollections();
    const { grantId } = await seedServiceWithChannel(colA);

    const updated = await setApiKeyAccessMappingCommand(admin(), grantId, {
      bindings: [{ claimType: "role", claimValue: "handlaggare", tagKey: "bygglov" }],
      unmappedUserAccess: "ceiling",
    });
    expect(updated).not.toBeNull();
    expect(await auditRows("admin.api_key.set_access_mapping")).toHaveLength(1);

    const grant = await loadApiKeyWithScope(grantId);
    expect(grant!.bindings).toHaveLength(1);
    expect(grant!.unmappedUserAccess).toBe("ceiling");
    // The scope axes were untouched.
    expect(grant!.collectionIds).toEqual([colA]);
  });
});

describe("service channel rotation", () => {
  it("rotates a direct-MCP channel and returns the one-time bearer", async () => {
    const { colA } = await seedCollections();
    const { grantId } = await seedServiceWithChannel(colA);
    const before = await db.select().from(apiKey).where(eq(apiKey.id, grantId));

    const result = await rotateServiceChannelCommand(admin(), SERVICE.slug, grantId);
    expect(result.cleartext).toBeTruthy();
    expect(await auditRows("admin.service.rotate_channel")).toHaveLength(1);

    const after = await db.select().from(apiKey).where(eq(apiKey.id, grantId));
    expect(after[0]!.tokenHash).not.toBe(before[0]!.tokenHash);
  });

  it("rejects rotation of a completion-chat channel (nothing to rotate)", async () => {
    const { colA } = await seedCollections();
    const cred = await createProviderCredential({
      kind: "openai",
      label: "chat-cred",
      apiKey: "sk-test-chat-XXXX",
    });
    const completion = await createCompletionModel({
      name: "Chat model",
      providerCredentialId: cred.id,
      modelName: "gpt-test",
    });
    const endpoint = await createCompletionEndpoint({
      slug: "medborgarchatt",
      name: "Medborgarchatt",
      completionModelId: completion.id,
      collections: [colA],
      capabilities: ["knowledge"],
    });
    await createServiceCommand(admin(), SERVICE);
    await attachServiceCollectionCommand(admin(), SERVICE.slug, { collectionId: colA });
    await attachServiceChannelCommand(admin(), SERVICE.slug, {
      apiKeyId: endpoint.grantId,
      mode: "completion_chat",
    });

    const err = await rotateServiceChannelCommand(admin(), SERVICE.slug, endpoint.grantId).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ServiceCommandError);
    expect((err as ServiceCommandError).code).toBe("ROTATION_UNAVAILABLE");
  });

  it("rejects raw rotation of a provisioned STANDALONE grant — sync installs the bearer", async () => {
    const { colA } = await seedCollections();
    const grant = await createApiKey({ name: "Provisionerad", collectionIds: [colA] });
    await recordBinding({
      apiKeyId: grant.id,
      targetType: "eneo",
      connectionId: "11111111-1111-1111-1111-111111111111",
      targetRef: "space-1",
      toolServerUrls: [],
      modelCreated: false,
    });

    await expect(rotateApiKeyCommand(admin(), grant.id)).rejects.toThrow(/sync_grant_provisioning/);
  });

  it("persists managed rotation failure, rejects the command, and audits the error", async () => {
    const { colA } = await seedCollections();
    const grant = await createApiKey({
      name: "Broken managed channel",
      surfaces: ["mcp"],
      collectionIds: [colA],
      capabilities: ["knowledge"],
    });
    await recordBinding({
      apiKeyId: grant.id,
      targetType: "eneo",
      connectionId: "22222222-2222-2222-2222-222222222222",
      targetRef: "missing-destination",
      toolServerUrls: [],
      modelCreated: false,
    });
    await createServiceCommand(admin(), SERVICE);
    await attachServiceCollectionCommand(admin(), SERVICE.slug, { collectionId: colA });
    await attachServiceChannelCommand(admin(), SERVICE.slug, {
      apiKeyId: grant.id,
      mode: "managed_integration",
    });

    const error = await rotateServiceChannelCommand(admin(), SERVICE.slug, grant.id).then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(ServiceCommandError);
    expect((error as ServiceCommandError).code).toBe("CHANNEL_OPERATION_FAILED");

    const detail = await loadServiceBySlug(SERVICE.slug);
    expect(detail?.channels[0]?.lastOperation).toBe("sync");
    expect(detail?.channels[0]?.lastOperationError).toBeTruthy();

    const rows = await auditRows("admin.service.rotate_channel");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.result).toBe("error");
  });
});

describe("mode-aware unpublish", () => {
  it("completion-chat unpublish deletes the endpoint AND its grant as one operation", async () => {
    const { colA } = await seedCollections();
    const cred = await createProviderCredential({
      kind: "openai",
      label: "chat-cred-2",
      apiKey: "sk-test-chat2-XXXX",
    });
    const completion = await createCompletionModel({
      name: "Chat model 2",
      providerCredentialId: cred.id,
      modelName: "gpt-test",
    });
    const endpoint = await createCompletionEndpoint({
      slug: "medborgarchatt",
      name: "Medborgarchatt",
      completionModelId: completion.id,
      collections: [colA],
      capabilities: ["knowledge"],
    });
    await createServiceCommand(admin(), SERVICE);
    await attachServiceCollectionCommand(admin(), SERVICE.slug, { collectionId: colA });
    await attachServiceChannelCommand(admin(), SERVICE.slug, {
      apiKeyId: endpoint.grantId,
      mode: "completion_chat",
    });

    const detail = await unpublishServiceChannelCommand(admin(), SERVICE.slug, endpoint.grantId);
    expect(detail.channels).toHaveLength(0);
    expect(await auditRows("admin.service.unpublish_channel")).toHaveLength(1);

    // Endpoint row gone, grant gone, channel row cascaded away.
    expect(await db.select().from(completionEndpoint)).toHaveLength(0);
    expect(await db.select().from(apiKey).where(eq(apiKey.id, endpoint.grantId))).toHaveLength(0);
    expect(await db.select().from(serviceChannel)).toHaveLength(0);
  });

  it("direct-MCP unpublish revokes the grant and detaches the channel", async () => {
    const { colA } = await seedCollections();
    const { grantId } = await seedServiceWithChannel(colA);

    const detail = await unpublishServiceChannelCommand(admin(), SERVICE.slug, grantId);
    expect(detail.channels).toHaveLength(0);
    const grant = await loadApiKeyWithScope(grantId);
    expect(grant!.revokedAt).not.toBeNull();
  });
});

describe("destructive blockers", () => {
  it("blocks collection deletion while any service declares it, then allows after detach", async () => {
    const { colA } = await seedCollections();
    await createServiceCommand(admin(), SERVICE);
    await attachServiceCollectionCommand(admin(), SERVICE.slug, { collectionId: colA });

    const err = await deleteCollectionCommand(admin(), "kolada").then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ServiceCommandError);
    expect((err as ServiceCommandError).code).toBe("COLLECTION_SERVICE_ATTACHED");
    expect((err as ServiceCommandError).metadata.services).toContain(SERVICE.name);

    await detachServiceCollectionCommand(admin(), SERVICE.slug, colA);
    const res = await deleteCollectionCommand(admin(), "kolada");
    expect(res.found).toBe(true);
  });

  it("blocks completion-endpoint scope edits and deletion while it is a service channel", async () => {
    const { colA } = await seedCollections();
    const cred = await createProviderCredential({
      kind: "openai",
      label: "chat-cred-3",
      apiKey: "sk-test-chat3-XXXX",
    });
    const completion = await createCompletionModel({
      name: "Chat model 3",
      providerCredentialId: cred.id,
      modelName: "gpt-test",
    });
    const endpoint = await createCompletionEndpoint({
      slug: "medborgarchatt",
      name: "Medborgarchatt",
      completionModelId: completion.id,
      collections: [colA],
      capabilities: ["knowledge"],
    });
    await createServiceCommand(admin(), SERVICE);
    await attachServiceCollectionCommand(admin(), SERVICE.slug, { collectionId: colA });
    await attachServiceChannelCommand(admin(), SERVICE.slug, {
      apiKeyId: endpoint.grantId,
      mode: "completion_chat",
    });

    // Scope axes are the service's declaration.
    await expect(
      updateCompletionEndpointCommand(admin(), "medborgarchatt", { collections: [] }),
    ).rejects.toMatchObject({ code: "ENDPOINT_SERVICE_CHANNEL" });
    // Deletion goes through the service's unpublish.
    await expect(deleteCompletionEndpointCommand(admin(), "medborgarchatt")).rejects.toMatchObject({
      code: "ENDPOINT_SERVICE_CHANNEL",
    });
    // Operational config stays editable with the endpoint intact.
    const updated = await updateCompletionEndpointCommand(admin(), "medborgarchatt", {
      rateLimitPerIp: 5,
      enabled: false,
    });
    expect(updated.rateLimitPerIp).toBe(5);
    expect(updated.enabled).toBe(false);
  });

  it("blocks connection deletion while grant bindings remain, naming services and standalone grants", async () => {
    const { colA } = await seedCollections();
    const { grantId } = await seedServiceWithChannel(colA);
    const standalone = await createApiKey({ name: "Fristående åtkomst", collectionIds: [colA] });
    const connection = await createConnection({
      label: "Eneo",
      baseUrl: "https://eneo.example.com",
      serviceKey: "sk-eneo-test",
    });
    for (const apiKeyId of [grantId, standalone.id]) {
      await recordBinding({
        apiKeyId,
        targetType: "eneo",
        connectionId: connection.id,
        targetRef: `space-${apiKeyId.slice(0, 4)}`,
        toolServerUrls: [],
        modelCreated: false,
      });
    }

    const err = await deleteEneoConnectionCommand(admin(), connection.id).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ServiceCommandError);
    expect((err as ServiceCommandError).code).toBe("CONNECTION_HAS_BINDINGS");
    expect((err as ServiceCommandError).metadata.services).toContain(SERVICE.name);
    expect((err as ServiceCommandError).metadata.grants).toContain("Fristående åtkomst");
    expect((err as ServiceCommandError).metadata.count).toBe(2);
  });
});
