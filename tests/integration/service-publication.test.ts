/**
 * Service-owned publication + legacy adoption — the aggregate's orchestration
 * verbs over a stubbed Eneo:
 *
 *   1. Publish mints a DEDICATED exact-scope grant, persists the intent and
 *      the access acknowledgment BEFORE the external call, provisions, and
 *      never widens any pre-existing grant.
 *   2. A failed external call leaves a visible retryable channel with the
 *      error recorded (nothing swallowed, nothing lost); retry with the
 *      recorded intent heals it.
 *   3. Unpublish tears down, revokes the dedicated grant, and removes the
 *      channel.
 *   4. Legacy adoption: safe grants auto-migrate (idempotently) into
 *      `migrated` services that stay unreviewed until confirmed; unsafe grants
 *      land in the inbox with named reasons.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { apiKey, serviceChannel } from "@/lib/db/schema";
import { makeAuthzContext, type AuthzContext } from "@/lib/auth/authz-context";
import { abilityForRole } from "@/lib/auth/rbac";
import { createApiKey, loadApiKeyWithScope } from "@/lib/auth/api-keys";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollectionWithPairedMcp } from "@/lib/providers/collections";
import { createConnection as createEneoConnection } from "@/lib/eneo/connection";
import { findBindingForGrant } from "@/lib/grants/target-bindings";
import {
  confirmServiceMigrationCommand,
  createServiceDraftCommand,
  listServiceMigrationInboxCommand,
  migrateEligibleServicesCommand,
  provisionServiceKnowledgeCommand,
  publishServiceChannelCommand,
  retryServicePublicationCommand,
  unpublishServiceChannelCommand,
} from "@/lib/commands/services";
import { loadServiceBySlug } from "@/lib/services/store";
import { closeQueueConnections } from "@/lib/queue/queues";
// Side-effect: register templates (collection create pairs an MCP server).
import "@/mcp-templates";

afterAll(async () => {
  await closeQueueConnections();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

let connectionId: string;
let collectionId: string;

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE service, service_collection, service_channel, api_key, api_key_collection, grant_target_binding, mcp_server, collection, embedding_model, provider_credential, eneo_connection, audit_log RESTART IDENTITY CASCADE`,
  );
  const cred = await createProviderCredential({
    kind: "openai",
    label: "svc-pub-cred",
    apiKey: "sk-test-svc-pub-XXXX",
  });
  const model = await createEmbeddingModel({
    name: "svc-pub-model",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: 3,
  });
  const c = await createCollectionWithPairedMcp({
    slug: "handbok",
    name: "Handbok",
    embeddingModelId: model.id,
  });
  collectionId = c.collection.id;
  const conn = await createEneoConnection({
    label: "Prod Eneo",
    baseUrl: "https://eneo.example.org",
    serviceKey: "eneo-service-key-xyz",
  });
  connectionId = conn.id;
});

function admin(): AuthzContext {
  return makeAuthzContext({
    actorKind: "operator",
    actorRef: "user-admin",
    ability: abilityForRole("admin"),
  });
}

/** Minimal stateful Eneo stub; `failRegistration` makes provisioning blow up. */
function stubEneo(opts: { failRegistration?: boolean } = {}) {
  const servers = new Map<string, Record<string, unknown>>();
  const spaces = new Map<string, { id: string; mcp_servers: { id: string }[] }>();
  const assistants = new Map<
    string,
    {
      id: string;
      mcp_servers: { id: string }[];
      mcp_tools: { tool_id: string; is_enabled: boolean }[];
      prompt: { text: string } | null;
    }
  >();
  let seq = 0;
  spaces.set("sp1", { id: "sp1", mcp_servers: [] });
  assistants.set("as1", { id: "as1", mcp_servers: [], mcp_tools: [], prompt: null });

  const fn = vi.fn(async (rawUrl: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(init.body as string) : undefined;
    const json = (b: unknown, status = 200) =>
      ({ ok: status < 300, status, text: async () => JSON.stringify(b ?? null) }) as Response;
    const rel = new URL(rawUrl).pathname.replace("/api/v1", "");

    if (rel === "/mcp-servers/") {
      if (method === "POST") {
        if (opts.failRegistration) return json({ detail: "eneo down" }, 500);
        const id = `e${++seq}`;
        const server = { id, ...(body as Record<string, unknown>) };
        servers.set(id, server);
        return json({ server, connection: { success: true, tools_discovered: 1 } });
      }
      return json([...servers.values()]);
    }
    if (/^\/mcp-servers\/settings\/[^/]+\/$/.test(rel) && method === "POST") return json(null);
    if (/^\/mcp-servers\/[^/]+\/tools\/sync\/$/.test(rel) && method === "POST") {
      return json({ new_tools: [{}], unchanged_count: 0 });
    }
    if (/^\/mcp-servers\/[^/]+\/tools\/review\/approve-all\/$/.test(rel) && method === "POST") {
      return json(null);
    }
    const toolsList = rel.match(/^\/mcp-servers\/([^/]+)\/tools\/$/);
    if (toolsList && method === "GET") {
      const sid = decodeURIComponent(toolsList[1]!);
      return json({ items: [{ id: `tool-${sid}`, name: "search_knowledge" }], count: 1 });
    }
    const serverIdOp = rel.match(/^\/mcp-servers\/([^/]+)\/$/);
    if (serverIdOp) {
      const id = decodeURIComponent(serverIdOp[1]!);
      if (method === "POST") {
        servers.set(id, { ...servers.get(id), ...(body as Record<string, unknown>), id });
        return json(servers.get(id));
      }
      if (method === "DELETE") {
        servers.delete(id);
        return json(null);
      }
    }
    if (rel === "/spaces/" && method === "GET") return json([...spaces.values()]);
    const spaceIdOp = rel.match(/^\/spaces\/([^/]+)\/$/);
    if (spaceIdOp) {
      const space = spaces.get(decodeURIComponent(spaceIdOp[1]!));
      if (!space) return json({}, 404);
      if (method === "GET") return json(space);
      if (method === "PATCH") {
        const b = body as { mcp_servers?: { id: string }[] };
        if (b.mcp_servers) space.mcp_servers = b.mcp_servers;
        return json(space);
      }
    }
    const asstIdOp = rel.match(/^\/assistants\/([^/]+)\/$/);
    if (asstIdOp) {
      const asst = assistants.get(decodeURIComponent(asstIdOp[1]!));
      if (!asst) return json({}, 404);
      if (method === "GET") return json(asst);
      if (method === "POST") {
        const b = body as {
          mcp_servers?: { id: string }[];
          mcp_tools?: { tool_id: string; is_enabled: boolean }[];
          prompt?: { text: string };
        };
        if (b.mcp_servers) asst.mcp_servers = b.mcp_servers;
        if (b.mcp_tools) asst.mcp_tools = b.mcp_tools;
        if (b.prompt) asst.prompt = { text: b.prompt.text };
        return json(asst);
      }
    }
    return json({}, 404);
  });
  vi.stubGlobal("fetch", fn);
}

async function draftWithKnowledge(): Promise<string> {
  const detail = await createServiceDraftCommand(admin(), {
    name: "Kolada-assistenten",
    purpose: "Svarar på frågor om Kolada",
  });
  await provisionServiceKnowledgeCommand(admin(), detail.slug, { collectionId });
  return detail.slug;
}

describe("publishServiceChannelCommand", () => {
  it("publishes to an existing space and records everything", async () => {
    const spaceUuid = "11111111-1111-1111-1111-111111111111";
    stubEneoWithSpace(spaceUuid);
    // A pre-existing unrelated grant that must never be widened or reused.
    const bystander = await createApiKey({ name: "Bystander", collectionIds: [collectionId] });
    const slug = await draftWithKnowledge();

    const detail = await publishServiceChannelCommand(admin(), slug, {
      connectionId,
      spaceId: spaceUuid,
      spaceName: "Analysrummet",
      acknowledgeAccess: true,
      label: "Eneo · Analysrummet",
    });

    const channel = detail.channels[0]!;
    expect(channel.mode).toBe("managed_integration");
    expect(channel.publicationTarget).toMatchObject({
      targetType: "eneo",
      connectionId,
      targetRef: spaceUuid,
      targetName: "Analysrummet",
    });
    expect(channel.accessAcknowledgedAt).not.toBeNull();
    expect(channel.accessAcknowledgedBy).toBe("user-admin");
    expect(channel.lastPublishAttemptAt).not.toBeNull();
    expect(channel.lastPublishError).toBeNull();
    expect(await findBindingForGrant(channel.apiKeyId)).not.toBeNull();

    // Dedicated grant: exactly the service's knowledge + behaviour, never a reuse.
    const grant = await loadApiKeyWithScope(channel.apiKeyId);
    expect(grant?.collectionIds).toEqual([collectionId]);
    expect(grant?.capabilities).toEqual(["knowledge"]);
    expect(channel.apiKeyId).not.toBe(bystander.id);

    // The bystander grant is untouched.
    const untouched = await loadApiKeyWithScope(bystander.id);
    expect(untouched?.collectionIds).toEqual([collectionId]);
    expect(untouched?.revokedAt).toBeNull();
  });

  it("records a failed provisioning on the channel — visible and retryable, then heals", async () => {
    stubEneo({ failRegistration: true });
    const slug = await draftWithKnowledge();
    const spaceUuid = "22222222-2222-2222-2222-222222222222";

    const detail = await publishServiceChannelCommand(admin(), slug, {
      connectionId,
      spaceId: spaceUuid,
      acknowledgeAccess: true,
    });

    const channel = detail.channels[0]!;
    expect(channel.lastPublishError).toBeTruthy();
    expect(channel.publicationTarget).not.toBeNull();
    expect(await findBindingForGrant(channel.apiKeyId)).toBeNull();

    // Eneo comes back (and knows the space this time) — retry with the
    // recorded intent clears the error and records the binding.
    stubEneoWithSpace(spaceUuid);
    const healed = await retryServicePublicationCommand(admin(), slug, channel.apiKeyId);
    const healedChannel = healed.channels[0]!;
    expect(healedChannel.lastPublishError).toBeNull();
    expect(await findBindingForGrant(channel.apiKeyId)).not.toBeNull();
  });

  it("unpublish tears down, revokes the dedicated grant, and removes the channel", async () => {
    const spaceUuid = "33333333-3333-3333-3333-333333333333";
    stubEneoWithSpace(spaceUuid);
    const slug = await draftWithKnowledge();
    const detail = await publishServiceChannelCommand(admin(), slug, {
      connectionId,
      spaceId: spaceUuid,
      acknowledgeAccess: true,
    });
    const channel = detail.channels[0]!;
    expect(channel.lastPublishError).toBeNull();
    expect(await findBindingForGrant(channel.apiKeyId)).not.toBeNull();

    const after = await unpublishServiceChannelCommand(admin(), slug, channel.apiKeyId);
    expect(after.channels).toHaveLength(0);
    expect(await findBindingForGrant(channel.apiKeyId)).toBeNull();
    const [grantRow] = await db.select().from(apiKey).where(eq(apiKey.id, channel.apiKeyId));
    expect(grantRow?.revokedAt).not.toBeNull();
  });

  it("refuses to publish a service without knowledge", async () => {
    stubEneo();
    const detail = await createServiceDraftCommand(admin(), {
      name: "Tom tjänst",
      purpose: "Saknar kunskap",
    });
    await expect(
      publishServiceChannelCommand(admin(), detail.slug, {
        connectionId,
        spaceId: "44444444-4444-4444-4444-444444444444",
        acknowledgeAccess: true,
      }),
    ).rejects.toThrow(/attach knowledge/);
  });
});

/** Same stub, but seeded with a caller-chosen space id (uuid) + assistant. */
function stubEneoWithSpace(spaceId: string) {
  const servers = new Map<string, Record<string, unknown>>();
  const spaces = new Map<string, { id: string; mcp_servers: { id: string }[] }>();
  let seq = 0;
  spaces.set(spaceId, { id: spaceId, mcp_servers: [] });

  const fn = vi.fn(async (rawUrl: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(init.body as string) : undefined;
    const json = (b: unknown, status = 200) =>
      ({ ok: status < 300, status, text: async () => JSON.stringify(b ?? null) }) as Response;
    const rel = new URL(rawUrl).pathname.replace("/api/v1", "");

    if (rel === "/mcp-servers/") {
      if (method === "POST") {
        const id = `e${++seq}`;
        const server = { id, ...(body as Record<string, unknown>) };
        servers.set(id, server);
        return json({ server, connection: { success: true, tools_discovered: 1 } });
      }
      return json([...servers.values()]);
    }
    if (/^\/mcp-servers\/settings\/[^/]+\/$/.test(rel) && method === "POST") return json(null);
    if (/^\/mcp-servers\/[^/]+\/tools\/sync\/$/.test(rel) && method === "POST") {
      return json({ new_tools: [{}], unchanged_count: 0 });
    }
    if (/^\/mcp-servers\/[^/]+\/tools\/review\/approve-all\/$/.test(rel) && method === "POST") {
      return json(null);
    }
    const toolsList = rel.match(/^\/mcp-servers\/([^/]+)\/tools\/$/);
    if (toolsList && method === "GET") {
      const sid = decodeURIComponent(toolsList[1]!);
      return json({ items: [{ id: `tool-${sid}`, name: "search_knowledge" }], count: 1 });
    }
    const serverIdOp = rel.match(/^\/mcp-servers\/([^/]+)\/$/);
    if (serverIdOp && method === "DELETE") {
      servers.delete(decodeURIComponent(serverIdOp[1]!));
      return json(null);
    }
    if (rel === "/spaces/" && method === "GET") return json([...spaces.values()]);
    const spaceIdOp = rel.match(/^\/spaces\/([^/]+)\/$/);
    if (spaceIdOp) {
      const space = spaces.get(decodeURIComponent(spaceIdOp[1]!));
      if (!space) return json({}, 404);
      if (method === "GET") return json(space);
      if (method === "PATCH") {
        const b = body as { mcp_servers?: { id: string }[] };
        if (b.mcp_servers) space.mcp_servers = b.mcp_servers;
        return json(space);
      }
    }
    return json({}, 404);
  });
  vi.stubGlobal("fetch", fn);
}

describe("legacy adoption", () => {
  it("classifies candidates and auto-migrates the safe ones, idempotently", async () => {
    // A safe candidate: explicit collections + explicit capabilities + live
    // direct-MCP use (lastUsedAt set).
    const safe = await createApiKey({
      name: "Kolada assistenten",
      collectionIds: [collectionId],
      capabilities: ["knowledge"],
    });
    await db.update(apiKey).set({ lastUsedAt: new Date() }).where(eq(apiKey.id, safe.id));

    // Blocked: unrestricted ceiling (capabilities explicit so the reason is isolated).
    const unrestricted = await createApiKey({ name: "Allt-nyckeln", capabilities: ["knowledge"] });
    await db.update(apiKey).set({ lastUsedAt: new Date() }).where(eq(apiKey.id, unrestricted.id));

    // Blocked: implicit capabilities (null scope).
    const implicit = await createApiKey({
      name: "Implicit-nyckeln",
      collectionIds: [collectionId],
    });
    await db.update(apiKey).set({ lastUsedAt: new Date() }).where(eq(apiKey.id, implicit.id));

    const inbox = await listServiceMigrationInboxCommand(admin());
    expect(inbox.eligible.map((e) => e.apiKeyId)).toEqual([safe.id]);
    const blockedById = new Map(inbox.blocked.map((b) => [b.apiKeyId, b.reasons]));
    expect(blockedById.get(unrestricted.id)).toEqual(["unrestricted"]);
    expect(blockedById.get(implicit.id)).toEqual(["implicitCapabilities"]);

    const first = await migrateEligibleServicesCommand(admin());
    expect(first.migrated).toHaveLength(1);
    const slug = first.migrated[0]!.slug;

    const migrated = await loadServiceBySlug(slug);
    expect(migrated?.origin).toBe("migrated");
    expect(migrated?.migrationReviewedAt).toBeNull();
    expect(migrated?.collections.map((c) => c.collectionId)).toEqual([collectionId]);
    expect(migrated?.channels[0]).toMatchObject({ apiKeyId: safe.id, mode: "direct_mcp" });
    // The grant is preserved untouched — same token hash family, not revoked.
    const grant = await loadApiKeyWithScope(safe.id);
    expect(grant?.revokedAt).toBeNull();

    // Idempotent: a second run adopts nothing new.
    const second = await migrateEligibleServicesCommand(admin());
    expect(second.migrated).toHaveLength(0);

    // Review confirmation stamps the operator.
    const reviewed = await confirmServiceMigrationCommand(admin(), slug);
    expect(reviewed.migrationReviewedAt).not.toBeNull();
    expect(reviewed.migrationReviewedBy).toBe("user-admin");
  });

  it("confirm refuses services that were not migrated", async () => {
    const detail = await createServiceDraftCommand(admin(), {
      name: "Vanlig tjänst",
      purpose: "Skapad i byggaren",
    });
    await expect(confirmServiceMigrationCommand(admin(), detail.slug)).rejects.toThrow(
      /not migrated/,
    );
  });
});

describe("channel publication state on the stored row", () => {
  it("persists intent before the external call (row exists even when Eneo is down)", async () => {
    stubEneo({ failRegistration: true });
    const slug = await draftWithKnowledge();
    await publishServiceChannelCommand(admin(), slug, {
      connectionId,
      spaceId: "55555555-5555-5555-5555-555555555555",
      acknowledgeAccess: true,
    });
    const rows = await db.select().from(serviceChannel);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.publicationTarget).not.toBeNull();
    expect(rows[0]!.lastPublishError).toBeTruthy();
  });
});
