/**
 * Service ("tjänst") command layer — the Stage 2 aggregate.
 *
 *   1. CRUD + audit: every mutation lands exactly one audit row; denied
 *      mutations land none.
 *   2. RBAC split: editors manage the service and its knowledge but CANNOT
 *      attach channels (needs `manage ApiKey`); viewers read only.
 *   3. Invariants: exact service policy, no unrestricted channels, one service
 *      per grant, and no removal that leaves a live delivery orphaned.
 *   4. Draft deletion keeps grants and collections.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { apiKey, auditLog, collection, service, serviceChannel } from "@/lib/db/schema";
import { makeAuthzContext, AuthzError, type AuthzContext } from "@/lib/auth/authz-context";
import { abilityForRole } from "@/lib/auth/rbac";
import { createApiKey } from "@/lib/auth/api-keys";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import {
  adoptServiceCandidateCommand,
  archiveServiceCommand,
  createServiceDraftCommand,
  createServiceFromSetupCommand,
  attachServiceChannelCommand,
  attachServiceCollectionCommand,
  createServiceCommand,
  deleteServiceCommand,
  detachServiceChannelCommand,
  detachServiceCollectionCommand,
  getServiceCommand,
  listServicesCommand,
  provisionServiceKnowledgeCommand,
  setServiceContentDefaultCommand,
  updateServiceCommand,
} from "@/lib/commands/services";
import { closeQueueConnections } from "@/lib/queue/queues";
// Side-effect: register templates (collection create pairs an MCP server).
import "@/mcp-templates";

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE service, service_collection, service_channel, api_key, mcp_server, collection, embedding_model, provider_credential, audit_log RESTART IDENTITY CASCADE`,
  );
});

function ctx(role: "admin" | "editor" | "viewer"): AuthzContext {
  return makeAuthzContext({
    actorKind: "operator",
    actorRef: `user-${role}`,
    ability: abilityForRole(role),
  });
}

async function seedCollections(): Promise<{ colA: string; colB: string }> {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "svc-cred",
    apiKey: "sk-test-svc-XXXX",
  });
  const model = await createEmbeddingModel({
    name: "svc-model",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: 3,
  });
  const a = await createCollection({ slug: "kolada", name: "Kolada", embeddingModelId: model.id });
  const b = await createCollection({
    slug: "utvecklardocs",
    name: "Utvecklardocs",
    embeddingModelId: model.id,
  });
  return { colA: a.id, colB: b.id };
}

/** `collectionIds: null` mints an UNRESTRICTED grant; an array is the exact ceiling. */
async function seedGrant(name: string, collectionIds: string[] | null): Promise<string> {
  const created = await createApiKey({ name, collectionIds, capabilities: ["knowledge"] });
  return created.id;
}

async function auditRows(action: string) {
  return db.select().from(auditLog).where(eq(auditLog.action, action));
}

const CREATE_INPUT = {
  slug: "kolada-assistent",
  name: "Kolada-assistenten",
  purpose: "Svarar på analytikers frågor om Kolada-nyckeltal.",
  audience: "Analytiker",
};

describe("service CRUD", () => {
  it("creates, lists, updates, archives, and audits each step", async () => {
    const created = await createServiceCommand(ctx("admin"), CREATE_INPUT);
    expect(created.slug).toBe("kolada-assistent");
    expect(created.ownerUserId).toBeNull();
    expect(await auditRows("admin.service.create")).toHaveLength(1);

    const listed = await listServicesCommand(ctx("viewer"));
    expect(listed).toHaveLength(1);
    expect(listed[0]!.collectionCount).toBe(0);
    expect(listed[0]!.channelCount).toBe(0);

    const updated = await updateServiceCommand(ctx("editor"), "kolada-assistent", {
      purpose: "Uppdaterat syfte.",
    });
    expect(updated.purpose).toBe("Uppdaterat syfte.");
    expect(await auditRows("admin.service.update")).toHaveLength(1);

    const archived = await archiveServiceCommand(ctx("editor"), "kolada-assistent");
    expect(archived.archivedAt).not.toBeNull();
    expect(await auditRows("admin.service.archive")).toHaveLength(1);
  });

  it("denies viewer mutations with no audit residue", async () => {
    expect(() => createServiceCommand(ctx("viewer"), CREATE_INPUT)).toThrow(AuthzError);
    expect(await auditRows("admin.service.create")).toHaveLength(0);
  });

  it("deletes only after channels are inactive and removed", async () => {
    const { colA } = await seedCollections();
    const grantId = await seedGrant("Kolada-grant", [colA]);
    await createServiceCommand(ctx("admin"), CREATE_INPUT);
    await attachServiceCollectionCommand(ctx("admin"), "kolada-assistent", { collectionId: colA });
    await attachServiceChannelCommand(ctx("admin"), "kolada-assistent", {
      apiKeyId: grantId,
      mode: "direct_mcp",
    });

    await expect(deleteServiceCommand(ctx("admin"), "kolada-assistent")).rejects.toThrow(
      /with channels cannot be deleted/,
    );
    await db.update(apiKey).set({ revokedAt: new Date() }).where(eq(apiKey.id, grantId));
    await detachServiceChannelCommand(ctx("admin"), "kolada-assistent", grantId);
    const first = await deleteServiceCommand(ctx("admin"), "kolada-assistent");
    expect(first.found).toBe(true);
    const second = await deleteServiceCommand(ctx("admin"), "kolada-assistent");
    expect(second.found).toBe(false);

    // The service and its links are gone; the grant + collection survive.
    expect(await db.select().from(service)).toHaveLength(0);
    expect(await db.select().from(serviceChannel)).toHaveLength(0);
    expect(await db.select().from(apiKey).where(eq(apiKey.id, grantId))).toHaveLength(1);
    expect(await db.select().from(collection).where(eq(collection.id, colA))).toHaveLength(1);
    // Exactly one delete audit row (the idempotent no-op writes none).
    expect(await auditRows("admin.service.delete")).toHaveLength(1);
  });
});

describe("service draft auto-provision", () => {
  it("creates NO knowledge space — a corpus is one input path among several", async () => {
    await seedCollections(); // first model becomes the deployment default
    const detail = await createServiceDraftCommand(ctx("admin"), {
      name: "Kolada-assistenten",
      purpose: "Svarar på analytikers frågor om Kolada-nyckeltal.",
    });
    // Auto-provisioning pre-decided the question the Inputs step exists to ask,
    // and left an empty unused space behind on every file-analysis service.
    expect(detail.collections).toHaveLength(0);
    expect(detail.setupState?.step).toBe("inputs");
    expect(await auditRows("admin.service.create")).toHaveLength(1);
    // The two seeded spaces are untouched: no new collection was created.
    expect(await auditRows("admin.collection.create")).toHaveLength(0);
  });

  it("lands the draft with no default embedding model configured", async () => {
    const detail = await createServiceDraftCommand(ctx("admin"), {
      name: "Modellös tjänst",
      purpose: "Skapad innan någon modell konfigurerats.",
    });
    expect(detail.collections).toHaveLength(0);
    expect(await auditRows("admin.service.create")).toHaveLength(1);
    expect(await db.select().from(collection)).toHaveLength(0);
  });
});

describe("knowledge attachments", () => {
  it("creates and attaches multiple operator-named knowledge spaces", async () => {
    await seedCollections();
    await createServiceCommand(ctx("admin"), CREATE_INPUT);

    const first = await provisionServiceKnowledgeCommand(ctx("admin"), "kolada-assistent", {
      name: "Policy archive",
    });
    const second = await provisionServiceKnowledgeCommand(ctx("admin"), "kolada-assistent", {
      name: "Policy archive",
    });

    expect(first.collections).toHaveLength(1);
    expect(second.collections).toHaveLength(2);
    expect(second.collections.map((entry) => entry.name)).toEqual([
      "Policy archive",
      "Policy archive",
    ]);
    expect(second.collections.map((entry) => entry.slug).sort()).toEqual([
      "policy-archive",
      "policy-archive-2",
    ]);
    expect(await auditRows("admin.collection.create")).toHaveLength(2);
    expect(await auditRows("admin.service.attach_collection")).toHaveLength(2);
  });

  it("attaches knowledge spaces without artificial primary/supporting roles", async () => {
    const { colA, colB } = await seedCollections();
    await createServiceCommand(ctx("editor"), CREATE_INPUT);

    await attachServiceCollectionCommand(ctx("editor"), "kolada-assistent", {
      collectionId: colA,
    });
    await attachServiceCollectionCommand(ctx("editor"), "kolada-assistent", {
      collectionId: colB,
    });

    const detail = await getServiceCommand(ctx("viewer"), "kolada-assistent");
    expect(detail.collections).toHaveLength(2);
    expect(detail.collections.map((entry) => entry.collectionId).sort()).toEqual(
      [colA, colB].sort(),
    );
    expect(detail.collections.find((entry) => entry.collectionId === colA)?.contentDefault).toBe(
      true,
    );
    expect(detail.collections.find((entry) => entry.collectionId === colB)?.contentDefault).toBe(
      false,
    );
    expect(await auditRows("admin.service.attach_collection")).toHaveLength(2);
  });

  it("persists one authoring default and promotes another space when it is detached", async () => {
    const { colA, colB } = await seedCollections();
    await createServiceCommand(ctx("editor"), CREATE_INPUT);
    await attachServiceCollectionCommand(ctx("editor"), "kolada-assistent", {
      collectionId: colA,
    });
    await attachServiceCollectionCommand(ctx("editor"), "kolada-assistent", {
      collectionId: colB,
    });

    const changed = await setServiceContentDefaultCommand(ctx("editor"), "kolada-assistent", {
      collectionId: colB,
    });
    expect(changed.collections.find((entry) => entry.collectionId === colB)?.contentDefault).toBe(
      true,
    );
    expect(changed.collections.filter((entry) => entry.contentDefault)).toHaveLength(1);
    expect(await auditRows("admin.service.set_content_default")).toHaveLength(1);

    const afterDetach = await detachServiceCollectionCommand(
      ctx("editor"),
      "kolada-assistent",
      colB,
    );
    expect(afterDetach.collections).toHaveLength(1);
    expect(afterDetach.collections[0]?.collectionId).toBe(colA);
    expect(afterDetach.collections[0]?.contentDefault).toBe(true);
  });

  it("blocks removing the last knowledge space while a channel is active", async () => {
    const { colA } = await seedCollections();
    const grantId = await seedGrant("Kolada-grant", [colA]);
    await createServiceCommand(ctx("admin"), CREATE_INPUT);
    await attachServiceCollectionCommand(ctx("admin"), "kolada-assistent", { collectionId: colA });
    await attachServiceChannelCommand(ctx("admin"), "kolada-assistent", {
      apiKeyId: grantId,
      mode: "direct_mcp",
    });

    await expect(
      detachServiceCollectionCommand(ctx("admin"), "kolada-assistent", colA),
    ).rejects.toThrow(/last knowledge space/);
    // Nothing changed, no audit row for the refused detach.
    const detail = await getServiceCommand(ctx("admin"), "kolada-assistent");
    expect(detail.collections).toHaveLength(1);
    expect(await auditRows("admin.service.detach_collection")).toHaveLength(0);

    // Revoke, detach the inactive channel, then the knowledge detaches cleanly.
    await db.update(apiKey).set({ revokedAt: new Date() }).where(eq(apiKey.id, grantId));
    await detachServiceChannelCommand(ctx("admin"), "kolada-assistent", grantId);
    const after = await detachServiceCollectionCommand(ctx("admin"), "kolada-assistent", colA);
    expect(after.collections).toHaveLength(0);
  });
});

describe("channel attachments", () => {
  it("enforces an exact knowledge policy", async () => {
    const { colA, colB } = await seedCollections();
    const grantId = await seedGrant("Bred grant", [colA, colB]);
    await createServiceCommand(ctx("admin"), CREATE_INPUT);
    // Service declares only colA; the grant also reaches colB → rejected.
    await attachServiceCollectionCommand(ctx("admin"), "kolada-assistent", { collectionId: colA });

    await expect(
      attachServiceChannelCommand(ctx("admin"), "kolada-assistent", {
        apiKeyId: grantId,
        mode: "direct_mcp",
      }),
    ).rejects.toThrow(/does not match the service policy/);
    expect(await auditRows("admin.service.attach_channel")).toHaveLength(0);

    // Declaring colB too makes the same attach valid.
    await attachServiceCollectionCommand(ctx("admin"), "kolada-assistent", { collectionId: colB });
    const detail = await attachServiceChannelCommand(ctx("admin"), "kolada-assistent", {
      apiKeyId: grantId,
      mode: "direct_mcp",
    });
    expect(detail.channels).toHaveLength(1);
    expect(detail.channels[0]!.label).toBe("Bred grant");
    expect(await auditRows("admin.service.attach_channel")).toHaveLength(1);
  });

  it("always rejects unrestricted grants", async () => {
    const { colA } = await seedCollections();
    const grantId = await seedGrant("Obegränsad", null);
    await createServiceCommand(ctx("admin"), CREATE_INPUT);
    await attachServiceCollectionCommand(ctx("admin"), "kolada-assistent", { collectionId: colA });

    await expect(
      attachServiceChannelCommand(ctx("admin"), "kolada-assistent", {
        apiKeyId: grantId,
        mode: "direct_mcp",
      }),
    ).rejects.toThrow(/unrestricted/);
  });

  it("a grant serves exactly one service", async () => {
    const { colA } = await seedCollections();
    const grantId = await seedGrant("Kolada-grant", [colA]);
    await createServiceCommand(ctx("admin"), CREATE_INPUT);
    await attachServiceCollectionCommand(ctx("admin"), "kolada-assistent", { collectionId: colA });
    await attachServiceChannelCommand(ctx("admin"), "kolada-assistent", {
      apiKeyId: grantId,
      mode: "direct_mcp",
    });

    await createServiceCommand(ctx("admin"), {
      slug: "andra-tjansten",
      name: "Andra tjänsten",
      purpose: "En annan tjänst.",
    });
    await attachServiceCollectionCommand(ctx("admin"), "andra-tjansten", { collectionId: colA });
    await expect(
      attachServiceChannelCommand(ctx("admin"), "andra-tjansten", {
        apiKeyId: grantId,
        mode: "direct_mcp",
      }),
    ).rejects.toThrow(/already a channel of service/);
  });

  it("editors cannot attach channels (manage ApiKey gate), viewers cannot mutate", async () => {
    const { colA } = await seedCollections();
    const grantId = await seedGrant("Kolada-grant", [colA]);
    await createServiceCommand(ctx("editor"), CREATE_INPUT);
    await attachServiceCollectionCommand(ctx("editor"), "kolada-assistent", { collectionId: colA });

    await expect(
      attachServiceChannelCommand(ctx("editor"), "kolada-assistent", {
        apiKeyId: grantId,
        mode: "direct_mcp",
      }),
    ).rejects.toThrow(AuthzError);
    expect(await auditRows("admin.service.attach_channel")).toHaveLength(0);

    await expect(
      attachServiceCollectionCommand(ctx("viewer"), "kolada-assistent", { collectionId: colA }),
    ).rejects.toThrow(AuthzError);
  });

  it("rejects revoked grants", async () => {
    const { colA } = await seedCollections();
    const grantId = await seedGrant("Snart borta", [colA]);
    await db.update(apiKey).set({ revokedAt: new Date() }).where(eq(apiKey.id, grantId));
    await createServiceCommand(ctx("admin"), CREATE_INPUT);
    await attachServiceCollectionCommand(ctx("admin"), "kolada-assistent", { collectionId: colA });

    await expect(
      attachServiceChannelCommand(ctx("admin"), "kolada-assistent", {
        apiKeyId: grantId,
        mode: "direct_mcp",
      }),
    ).rejects.toThrow(/revoked/);
  });
});

describe("create from setup (wizard orchestration)", () => {
  it("derives a deduped slug, attaches knowledge, and allows editors", async () => {
    const { colA, colB } = await seedCollections();

    const first = await createServiceFromSetupCommand(ctx("editor"), {
      name: "Kolada assistenten",
      purpose: "Svarar på frågor om nyckeltal.",
      collectionIds: [colA, colB],
    });
    expect(first.slug).toBe("kolada-assistenten");
    expect(first.collections.map((entry) => entry.collectionId).sort()).toEqual(
      [colA, colB].sort(),
    );
    expect(first.channels).toHaveLength(0);

    // Same name again ⇒ the slug dedupes instead of failing.
    const second = await createServiceFromSetupCommand(ctx("editor"), {
      name: "Kolada assistenten",
      purpose: "En andra tjänst.",
      collectionIds: [colA],
    });
    expect(second.slug).toBe("kolada-assistenten-2");
  });
});

describe("adopt candidate", () => {
  it("adopts a scoped grant: service + knowledge from the ceiling + channel", async () => {
    const { colA, colB } = await seedCollections();
    const grantId = await seedGrant("Kolada-grant", [colA, colB]);

    const detail = await adoptServiceCandidateCommand(ctx("admin"), {
      apiKeyId: grantId,
      slug: "kolada-assistent",
      name: "Kolada-assistenten",
      purpose: "Svarar på analytikers frågor om Kolada-nyckeltal.",
    });

    expect(detail.collections.map((c) => c.collectionId).sort()).toEqual([colA, colB].sort());
    expect(detail.channels).toHaveLength(1);
    expect(detail.channels[0]!.apiKeyId).toBe(grantId);
    // The grant row is untouched (same token hash, not re-minted).
    expect(await db.select().from(apiKey).where(eq(apiKey.id, grantId))).toHaveLength(1);
    // Composed audit trail: create + 2 attach_collection + attach_channel.
    expect(await auditRows("admin.service.create")).toHaveLength(1);
    expect(await auditRows("admin.service.attach_collection")).toHaveLength(2);
    expect(await auditRows("admin.service.attach_channel")).toHaveLength(1);
  });

  it("refuses an unrestricted candidate and creates nothing", async () => {
    const grantId = await seedGrant("Obegränsad", null);

    await expect(
      adoptServiceCandidateCommand(ctx("admin"), {
        apiKeyId: grantId,
        slug: "bred-tjanst",
        name: "Bred tjänst",
        purpose: "Allt.",
      }),
    ).rejects.toThrow(/unrestricted/);
    // Fail-fast: no service row, no audit rows.
    expect(await db.select().from(service)).toHaveLength(0);
    expect(await auditRows("admin.service.create")).toHaveLength(0);
  });
});
