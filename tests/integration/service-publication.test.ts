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
import {
  apiKey,
  auditLog,
  dataSource,
  grantTargetBinding,
  serviceChannel,
  sourceDocument,
  uploadedFile,
} from "@/lib/db/schema";
import { _resetConfigCache } from "@/lib/config";
import { listEnablements } from "@/lib/services/channel-enablements";
import { makeAuthzContext, type AuthzContext } from "@/lib/auth/authz-context";
import { abilityForRole } from "@/lib/auth/rbac";
import {
  createApiKey,
  getApiKeyDataSources,
  loadApiKeyWithScope,
  setApiKeyScope,
} from "@/lib/auth/api-keys";
import { loadServiceOverview } from "@/lib/services/overview";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createConnection as createEneoConnection } from "@/lib/eneo/connection";
import { createConnection as createOpenWebUiConnection } from "@/lib/openwebui/connection";
import { findBindingForGrant } from "@/lib/grants/target-bindings";
import {
  attachServiceCollectionCommand,
  confirmServiceMigrationCommand,
  createDirectServiceCommand,
  diagnoseServiceChannelCommand,
  createServiceCommand,
  createServiceDraftCommand,
  listServiceMigrationInboxCommand,
  migrateEligibleServicesCommand,
  provisionServiceKnowledgeCommand,
  publishServiceChannelCommand,
  rotateServiceChannelCommand,
  setServiceChannelRestIntakeCommand,
  syncServiceChannelCommand,
  saveServiceSetupStateCommand,
  unpublishServiceChannelCommand,
  updateServiceCommand,
} from "@/lib/commands/services";
import { loadServiceBySlug } from "@/lib/services/store";
import {
  loadDocumentStatsByCollection,
  loadServiceDocumentStats,
  sumDocumentStats,
} from "@/lib/services/document-stats";
import { resolveServiceLaunchTarget } from "@/lib/integrations/registry";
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
let embeddingModelId: string;

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE service, service_collection, service_channel, api_key, api_key_collection, grant_target_binding, collection, embedding_model, provider_credential, eneo_connection, openwebui_connection, audit_log RESTART IDENTITY CASCADE`,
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
  const c = await createCollection({
    slug: "handbok",
    name: "Handbok",
    embeddingModelId: model.id,
  });
  collectionId = c.id;
  embeddingModelId = model.id;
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
  // A draft starts with NO knowledge space — the Inputs step provisions one
  // when the operator picks durable knowledge. Do that here, then land the
  // gate-passing document in it.
  const withSpace = await provisionServiceKnowledgeCommand(admin(), detail.slug, {});
  const autoCollectionId = withSpace.collections[0]!.collectionId;
  await db.insert(uploadedFile).values({
    collectionId: autoCollectionId,
    name: "test.pdf",
    mimeType: "application/pdf",
    sizeBytes: 100,
    status: "queued",
    embeddingModelId,
    storageKey: `tests/${detail.slug}/test.pdf`,
  });
  return detail.slug;
}

function eneoInput(
  spaceId: string,
  opts: { spaceName?: string; label?: string; assistantId?: string } = {},
) {
  return {
    destination: {
      kind: "integration" as const,
      target: {
        type: "eneo" as const,
        connectionId,
        surface: {
          kind: "space" as const,
          space: { mode: "existing" as const, spaceId },
          ...(opts.assistantId
            ? {
                assistant: {
                  mode: "existing" as const,
                  assistantId: opts.assistantId,
                },
              }
            : {}),
        },
      },
      presentation: {
        integrationLabel: "Eneo",
        destinationLabel: opts.spaceName ?? spaceId,
      },
      ...(opts.assistantId ? {} : { allowTargetWithoutUserSurface: true as const }),
    },
    ...(opts.label ? { label: opts.label } : {}),
  };
}

describe("publishServiceChannelCommand", () => {
  it("publishes to an existing space and records everything", async () => {
    const spaceUuid = "11111111-1111-1111-1111-111111111111";
    stubEneoWithSpace(spaceUuid);
    // A pre-existing unrelated grant that must never be widened or reused.
    const bystander = await createApiKey({ name: "Bystander", collectionIds: [collectionId] });
    const slug = await draftWithKnowledge();

    const { detail } = await publishServiceChannelCommand(
      admin(),
      slug,
      eneoInput(spaceUuid, {
        spaceName: "Analysrummet",
        label: "Eneo · Analysrummet",
      }),
    );

    const channel = detail.channels[0]!;
    expect(channel.mode).toBe("managed_integration");
    expect(channel.publicationTarget).toMatchObject({
      type: "eneo",
      connectionId,
      surface: {
        kind: "space" as const,
        space: { mode: "existing", spaceId: spaceUuid },
      },
    });
    expect(channel.lastOperationAttemptAt).not.toBeNull();
    expect(channel.lastOperationError).toBeNull();
    expect(await findBindingForGrant(channel.apiKeyId)).not.toBeNull();

    // Dedicated grant: exactly the service's knowledge + behaviour, never a reuse.
    const grant = await loadApiKeyWithScope(channel.apiKeyId);
    const serviceCollections = detail.collections.map((c) => c.collectionId);
    expect(serviceCollections).toHaveLength(1);
    expect(grant?.collectionIds).toEqual(serviceCollections);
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

    const { detail } = await publishServiceChannelCommand(admin(), slug, eneoInput(spaceUuid));

    const channel = detail.channels[0]!;
    expect(channel.lastOperationError).toBeTruthy();
    expect(channel.publicationTarget).not.toBeNull();
    expect(await findBindingForGrant(channel.apiKeyId)).toBeNull();

    // Eneo comes back (and knows the space this time) — retry with the
    // recorded intent clears the error and records the binding.
    stubEneoWithSpace(spaceUuid);
    const healed = await syncServiceChannelCommand(admin(), slug, channel.apiKeyId);
    const healedChannel = healed.channels[0]!;
    expect(healedChannel.lastOperationError).toBeNull();
    expect(await findBindingForGrant(channel.apiKeyId)).not.toBeNull();
  });

  it("reconciles managed channels after behavior changes and audits the synchronization", async () => {
    const spaceUuid = "77777777-7777-7777-7777-777777777777";
    stubEneoWithSpace(spaceUuid);
    const slug = await draftWithKnowledge();
    const { detail: published } = await publishServiceChannelCommand(
      admin(),
      slug,
      eneoInput(spaceUuid),
    );
    const channel = published.channels[0]!;

    await updateServiceCommand(admin(), slug, {
      capabilities: ["knowledge", "deep_retrieve"],
    });

    const reconciled = await loadServiceBySlug(slug);
    expect(reconciled?.channels[0]).toMatchObject({
      apiKeyId: channel.apiKeyId,
      lastOperation: "sync",
      lastOperationError: null,
    });
    const grant = await loadApiKeyWithScope(channel.apiKeyId);
    expect(grant?.capabilities).toEqual(["knowledge", "deep_retrieve"]);
    const syncAudits = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "admin.service.sync_channel"));
    expect(syncAudits).toHaveLength(1);
    expect(syncAudits[0]?.params).toMatchObject({
      slug,
      apiKeyId: channel.apiKeyId,
      trigger: "service_reconcile",
    });
  });

  it("unpublish tears down, revokes the dedicated grant, and removes the channel", async () => {
    const spaceUuid = "33333333-3333-3333-3333-333333333333";
    stubEneoWithSpace(spaceUuid);
    const slug = await draftWithKnowledge();
    const { detail } = await publishServiceChannelCommand(admin(), slug, eneoInput(spaceUuid));
    const channel = detail.channels[0]!;
    expect(channel.lastOperationError).toBeNull();
    expect(await findBindingForGrant(channel.apiKeyId)).not.toBeNull();

    const after = await unpublishServiceChannelCommand(admin(), slug, channel.apiKeyId);
    expect(after.channels).toHaveLength(0);
    expect(await findBindingForGrant(channel.apiKeyId)).toBeNull();
    const [grantRow] = await db.select().from(apiKey).where(eq(apiKey.id, channel.apiKeyId));
    expect(grantRow?.revokedAt).not.toBeNull();
  });

  it("refuses to publish a knowledge-reading service with no knowledge attached", async () => {
    stubEneo();
    // Bypass the draft path — a draft auto-provisions its space, so the bare
    // create is the only way to reach the input-path gate.
    const detail = await createServiceCommand(admin(), {
      slug: "tom-tjanst",
      name: "Tom tjänst",
      purpose: "Saknar kunskap",
      capabilities: ["knowledge"],
    });
    await expect(
      publishServiceChannelCommand(
        admin(),
        detail.slug,
        eneoInput("44444444-4444-4444-4444-444444444444"),
      ),
    ).rejects.toThrow(/NO_INPUT_PATH/);
  });

  it("a preset draft opens on Destination with Inputs and Behavior already answered", async () => {
    // The point of a preset: the two steps that hold no decision are answered
    // up front, so the operator lands on the one choice that remains.
    const detail = await createServiceDraftCommand(admin(), {
      name: "Filanalys bygglov",
      preset: "fileAnalysis",
    });

    expect(detail.capabilityScope).toEqual(["file_workbench"]);
    expect(detail.setupState?.step).toBe("destination");
    expect(detail.setupState?.inputChoices).toEqual(["ephemeralFiles"]);
    // Still no knowledge space — a preset is collection-less by construction.
    expect(detail.collections).toEqual([]);
  });

  it("an explicit capability set wins over the preset's", async () => {
    const detail = await createServiceDraftCommand(admin(), {
      name: "Egen blandning",
      preset: "fileAnalysis",
      capabilities: ["knowledge", "tabular"],
    });
    expect(detail.capabilityScope).toEqual(["knowledge", "tabular"]);
  });

  it("a preset service publishes through the same gates, ending on a runtime URL", async () => {
    stubEneo();
    const detail = await createServiceDraftCommand(admin(), {
      name: "Filanalys bygglov",
      preset: "fileAnalysis",
    });

    const { credential } = await publishServiceChannelCommand(admin(), detail.slug, {
      destination: { kind: "direct_mcp" },
    });
    expect(credential!.endpoints[0]!.mcpUrl).toContain("/mcp/runtime/");

    // And the grant keeps the explicit EMPTY ceiling, never widening to "all".
    const grant = await loadApiKeyWithScope(credential!.apiKeyId);
    expect(grant?.collectionIds).toEqual([]);
  });

  it("publishes a workbench-only service with ZERO knowledge spaces", async () => {
    stubEneo();
    // The exit criterion: an operator publishes a spreadsheet-analysis service
    // with no corpus. `file_workbench` works on what the caller uploads, so
    // there is nothing to attach and nothing to index.
    const detail = await createServiceCommand(admin(), {
      slug: "filanalys",
      name: "Filanalys",
      purpose: "Analyserar bifogade kalkylblad",
      capabilities: ["file_workbench"],
    });

    const { detail: published, credential } = await publishServiceChannelCommand(
      admin(),
      detail.slug,
      { destination: { kind: "direct_mcp" } },
    );

    expect(published.channels).toHaveLength(1);
    expect(credential!.endpoints[0]!.mcpUrl).toContain("/mcp/runtime/");

    // The channel grant carries an EXPLICIT EMPTY ceiling — reaching nothing,
    // never "everything". This is the trap the tri-state exists to close.
    const grant = await loadApiKeyWithScope(published.channels[0]!.apiKeyId);
    expect(grant?.collectionIds).toEqual([]);

    // …and the lifecycle reads ready: no corpus is expected, so neither the
    // "no knowledge" nor the "unrestricted channel" issue applies.
    const overview = await loadServiceOverview(detail.slug);
    expect(overview!.lifecycle.state).toBe("ready");
    const kinds = overview!.lifecycle.issues.map((i) => i.kind);
    expect(kinds).not.toContain("noKnowledge");
    expect(kinds).not.toContain("noDocuments");
    expect(kinds).not.toContain("channelUnrestricted");
  });

  it("rejects empty and failed-only knowledge, but accepts queued documents", async () => {
    stubEneo();
    const detail = await createServiceDraftCommand(admin(), {
      name: "Dokumentgrind",
      purpose: "Verifierar dokumentkravet",
    });
    await provisionServiceKnowledgeCommand(admin(), detail.slug, { collectionId });
    const input = eneoInput("55555555-5555-5555-5555-555555555555");

    await expect(publishServiceChannelCommand(admin(), detail.slug, input)).rejects.toThrow(
      /NO_DOCUMENTS/,
    );

    await db.insert(uploadedFile).values({
      collectionId,
      name: "failed.pdf",
      mimeType: "application/pdf",
      sizeBytes: 100,
      status: "failed",
      embeddingModelId,
      storageKey: `tests/${detail.slug}/failed.pdf`,
    });
    await expect(publishServiceChannelCommand(admin(), detail.slug, input)).rejects.toThrow(
      /NO_USABLE_DOCUMENTS/,
    );

    await db.insert(uploadedFile).values({
      collectionId,
      name: "queued.pdf",
      mimeType: "application/pdf",
      sizeBytes: 100,
      status: "queued",
      embeddingModelId,
      storageKey: `tests/${detail.slug}/queued.pdf`,
    });
    const published = await publishServiceChannelCommand(admin(), detail.slug, input);
    expect(published.detail.channels).toHaveLength(1);
  });

  it("counts a processed spreadsheet as usable knowledge — the tabular pipeline writes no document", async () => {
    stubEneo();
    const detail = await createServiceDraftCommand(admin(), {
      name: "Tabellgrind",
      purpose: "Verifierar att en tabellfil räknas som kunskap",
    });
    const withSpace = await provisionServiceKnowledgeCommand(admin(), detail.slug, {});
    const spaceId = withSpace.collections[0]!.collectionId;
    await updateServiceCommand(admin(), detail.slug, { capabilities: ["tabular"] });

    // A finished tabular upload has no `source_document` behind it — only the
    // metadata the workbench queries. A processed text upload with neither is
    // NOT knowledge (its document was never written), so it stays out.
    await db.insert(uploadedFile).values({
      collectionId: spaceId,
      name: "orphan.pdf",
      mimeType: "application/pdf",
      sizeBytes: 100,
      status: "ready",
      embeddingModelId,
      storageKey: `tests/${detail.slug}/orphan.pdf`,
    });
    expect(await loadServiceDocumentStats([spaceId])).toEqual({ ready: 0, pending: 0, failed: 0 });

    await db.insert(uploadedFile).values({
      collectionId: spaceId,
      name: "register.xlsx",
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      sizeBytes: 100,
      status: "ready",
      embeddingModelId,
      storageKey: `tests/${detail.slug}/register.xlsx`,
      tabularMetadata: { kind: "xlsx", sheets: [] },
    });
    expect(await loadServiceDocumentStats([spaceId])).toMatchObject({ ready: 1 });
    expect(
      sumDocumentStats(await loadDocumentStatsByCollection([spaceId]), [spaceId]),
    ).toMatchObject({ ready: 1 });

    const published = await publishServiceChannelCommand(admin(), detail.slug, {
      destination: { kind: "direct_mcp" },
    });
    expect(published.detail.channels).toHaveLength(1);
  });

  it("requires a configured source to produce a usable document before publication", async () => {
    stubEneo();
    const detail = await createServiceDraftCommand(admin(), {
      name: "Källgrind",
      purpose: "Verifierar att en källa måste ha läst in kunskap",
    });
    await provisionServiceKnowledgeCommand(admin(), detail.slug, { collectionId });
    const input = eneoInput("77777777-7777-7777-7777-777777777777");

    // A bare manual_upload container has no document pipeline state — still blocked.
    await db.insert(dataSource).values({
      collectionId,
      kind: "manual_upload",
      name: "Uppladdningar",
      slug: "manual-uploads",
    });
    await expect(publishServiceChannelCommand(admin(), detail.slug, input)).rejects.toThrow(
      /NO_DOCUMENTS/,
    );

    // Configuration alone is not usable knowledge: the first crawl must land.
    const [webSource] = await db
      .insert(dataSource)
      .values({
        collectionId,
        kind: "web",
        name: "Kommunens webbplats",
        slug: "kommunens-webbplats",
      })
      .returning({ id: dataSource.id });
    await expect(publishServiceChannelCommand(admin(), detail.slug, input)).rejects.toThrow(
      /NO_DOCUMENTS/,
    );

    if (!webSource) throw new Error("expected web source");
    const now = new Date();
    await db.insert(sourceDocument).values({
      collectionId,
      dataSourceId: webSource.id,
      kind: "web_page",
      externalId: "https://kommun.example.test/",
      title: "Kommunens webbplats",
      uri: "https://kommun.example.test/",
      mimeType: "text/html",
      rawText: "Välkommen till kommunen.",
      contentHash: Buffer.from("kommunens-webbplats"),
      status: "ready",
      embeddingModelId,
      indexedAt: now,
      effectiveDate: now,
    });
    const published = await publishServiceChannelCommand(admin(), detail.slug, input);
    expect(published.detail.channels).toHaveLength(1);
  });

  it("requires an assistant unless the operator explicitly chooses advanced space-only", async () => {
    const slug = await draftWithKnowledge();
    const input = eneoInput("66666666-6666-6666-6666-666666666666");
    const { allowTargetWithoutUserSurface: _advanced, ...standardDestination } = input.destination;
    const standardInput = { ...input, destination: standardDestination };

    await expect(publishServiceChannelCommand(admin(), slug, standardInput)).rejects.toThrow(
      /ASSISTANT_REQUIRED/,
    );
  });

  it("persists the exact setup step and replaces the destination draft", async () => {
    const detail = await createServiceDraftCommand(admin(), {
      name: "Återupptagbar",
      purpose: "Kan återupptas efter omladdning",
    });
    const saved = await saveServiceSetupStateCommand(admin(), detail.slug, {
      step: "review",
      publicationDraft: {
        destination: {
          kind: "integration",
          target: {
            type: "eneo",
            connectionId,
            surface: {
              kind: "space" as const,
              space: { mode: "existing", spaceId: "space-a" },
              assistant: { mode: "existing", assistantId: "assistant-a" },
            },
          },
          presentation: {
            integrationLabel: "Eneo",
            destinationLabel: "Space A",
            surfaceLabel: "Assistant A",
          },
        },
      },
    });
    expect(saved.setupState?.step).toBe("review");
    expect(saved.setupState?.publicationDraft?.destination).toMatchObject({
      target: { surface: { space: { spaceId: "space-a" } } },
    });

    const changed = await saveServiceSetupStateCommand(admin(), detail.slug, {
      step: "destination",
      publicationDraft: {
        destination: {
          kind: "integration",
          target: {
            type: "eneo",
            connectionId,
            surface: {
              kind: "space" as const,
              space: { mode: "existing", spaceId: "space-b" },
              assistant: { mode: "existing", assistantId: "assistant-b" },
            },
          },
          presentation: {
            integrationLabel: "Eneo",
            destinationLabel: "Space B",
            surfaceLabel: "Assistant B",
          },
        },
      },
    });
    expect(changed.setupState?.step).toBe("destination");
    expect(changed.setupState?.publicationDraft?.destination).toMatchObject({
      target: { surface: { space: { spaceId: "space-b" } } },
    });
  });

  it("resolves assistant and space-only launch actions without leaking Eneo URLs into Services", async () => {
    await expect(
      resolveServiceLaunchTarget({
        type: "eneo",
        connectionId,
        surface: {
          kind: "space" as const,
          space: { mode: "existing", spaceId: "space-1" },
          assistant: { mode: "existing", assistantId: "assistant-1" },
        },
      }),
    ).resolves.toEqual({
      kind: "test",
      href: "https://eneo.example.org/spaces/space-1/chat/?type=assistant&id=assistant-1&tab=chat",
    });

    await expect(
      resolveServiceLaunchTarget({
        type: "eneo",
        connectionId,
        surface: {
          kind: "space" as const,
          space: { mode: "existing", spaceId: "space-1" },
        },
      }),
    ).resolves.toEqual({
      kind: "open-space",
      href: "https://eneo.example.org/spaces/space-1",
    });
  });
});

/** Same stub, but seeded with a caller-chosen space id (uuid) + assistant. */
function stubEneoWithSpace(...spaceIds: string[]) {
  const servers = new Map<string, Record<string, unknown>>();
  const spaces = new Map<string, { id: string; mcp_servers: { id: string }[] }>();
  let seq = 0;
  for (const spaceId of spaceIds) spaces.set(spaceId, { id: spaceId, mcp_servers: [] });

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
    if (serverIdOp) {
      const id = decodeURIComponent(serverIdOp[1]!);
      if (method === "GET") {
        const server = servers.get(id);
        return server ? json(server) : json({}, 404);
      }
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
    return json({}, 404);
  });
  vi.stubGlobal("fetch", fn);
  return {
    servers: () => [...servers.values()],
    space: (id: string) => spaces.get(id),
  };
}

describe("channel reuse per connection", () => {
  it("a second publish into the same connection extends the one channel instead of minting a sibling", async () => {
    const spaceA = "11111111-1111-1111-1111-11111111111a";
    const spaceB = "11111111-1111-1111-1111-11111111111b";
    const eneo = stubEneoWithSpace(spaceA, spaceB);
    const slug = await draftWithKnowledge();

    const first = await publishServiceChannelCommand(
      admin(),
      slug,
      eneoInput(spaceA, { spaceName: "Rum A" }),
    );
    expect(first.detail.channels).toHaveLength(1);
    const apiKeyId = first.detail.channels[0]!.apiKeyId;

    const second = await publishServiceChannelCommand(
      admin(),
      slug,
      eneoInput(spaceB, { spaceName: "Rum B" }),
    );
    // Same channel, same grant, NO one-time credential minted again.
    expect(second.credential).toBeNull();
    expect(second.detail.channels).toHaveLength(1);
    expect(second.detail.channels[0]!.apiKeyId).toBe(apiKeyId);
    expect(second.detail.channels[0]!.lastOperationError).toBeNull();

    // ONE registration at the vendor — the "Ladan · X (2)" duplicate is gone —
    // and it is enabled on BOTH spaces.
    expect(eneo.servers()).toHaveLength(1);
    const serverId = (eneo.servers()[0] as { id: string }).id;
    expect(eneo.space(spaceA)?.mcp_servers).toEqual([{ id: serverId }]);
    expect(eneo.space(spaceB)?.mcp_servers).toEqual([{ id: serverId }]);

    // The reach list records both spaces, each with its own acknowledgment.
    const enablements = await listEnablements(second.detail.channels[0]!.id);
    const spaceRows = enablements.filter((row) => row.kind === "space");
    expect(spaceRows.map((row) => row.targetRef).sort()).toEqual([spaceA, spaceB]);
    for (const row of spaceRows) {
      expect(row.origin).toBe("ladan");
      expect(row.acknowledgedAt).not.toBeNull();
      expect(row.acknowledgedBy).toBe("user-admin");
    }

    // The extension is audited as an enable, not a publish.
    const audits = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "admin.service.enable_channel_surface"));
    expect(audits).toHaveLength(1);
  });
});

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
    await updateServiceCommand(admin(), slug, {
      purpose: "Svarar på frågor om Kolada",
      audience: "Analytiker",
    });
    const reviewed = await confirmServiceMigrationCommand(admin(), slug);
    expect(reviewed.migrationReviewedAt).not.toBeNull();
    expect(reviewed.migrationReviewedBy).toBe("user-admin");
  });

  it("carries the grant's content-tag slice onto the adopted service", async () => {
    // Adoption declares the service FROM the grant. If it drops the grant's
    // avgränsning, the service and the grant disagree, and the first save that
    // syncs channels pushes the service's NULL slice down — silently widening
    // the grant's reach to the whole corpus.
    const sliced = await createApiKey({
      name: "Bygglovsnyckeln",
      collectionIds: [collectionId],
      capabilities: ["knowledge"],
      knowledgeTags: ["bygglov"],
    });
    await db.update(apiKey).set({ lastUsedAt: new Date() }).where(eq(apiKey.id, sliced.id));

    const { migrated } = await migrateEligibleServicesCommand(admin());
    expect(migrated).toHaveLength(1);

    const adopted = await loadServiceBySlug(migrated[0]!.slug);
    expect(adopted?.knowledgeTags).toEqual(["bygglov"]);

    // And the grant keeps its slice after a service save re-stamps the channel.
    await updateServiceCommand(admin(), migrated[0]!.slug, { audience: "Handläggare" });
    const grant = await loadApiKeyWithScope(sliced.id);
    expect(grant?.knowledgeTags).toEqual(["bygglov"]);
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

  it("re-syncs a managed candidate's delivery on adoption — the URL cutover is zero-touch", async () => {
    stubEneo();
    const candidate = await createApiKey({
      name: "Eneo-leveransen",
      collectionIds: [collectionId],
      capabilities: ["knowledge"],
    });
    await db
      .update(apiKey)
      .set({ lastUsedAt: new Date(), origin: "eneo" })
      .where(eq(apiKey.id, candidate.id));
    await db.insert(grantTargetBinding).values({
      apiKeyId: candidate.id,
      targetType: "eneo",
      connectionId,
      targetRef: "sp1",
      toolServerUrls: ["https://old.example.test/mcp/legacy"],
      modelCreated: false,
      targetMeta: { spaceId: "sp1", spaceName: "Space 1", eneoServerIds: [] },
    });

    const { migrated } = await migrateEligibleServicesCommand(admin());
    expect(migrated).toHaveLength(1);
    const adopted = await loadServiceBySlug(migrated[0]!.slug);
    const channel = adopted!.channels[0]!;
    expect(channel.mode).toBe("managed_integration");
    // The adoption ran a sync against the recorded destination and it
    // completed — the provisioner installed the runtime URL downstream.
    expect(channel.lastOperation).toBe("sync");
    expect(channel.lastOperationError).toBeNull();
    const binding = await findBindingForGrant(candidate.id);
    expect(binding?.toolServerUrls.join(" ")).toContain("/mcp/runtime/");
  });
});

describe("the direct-access quick create", () => {
  it("creates and publishes in one call — full service, show-once credential", async () => {
    // The publish gates still run: the corpus must hold at least one document.
    await db.insert(uploadedFile).values({
      collectionId,
      name: "underlag.pdf",
      mimeType: "application/pdf",
      sizeBytes: 100,
      status: "queued",
      embeddingModelId,
      storageKey: "tests/direct/underlag.pdf",
    });
    const { detail, credential } = await createDirectServiceCommand(admin(), {
      name: "Skript-nyckeln",
      collectionIds: [collectionId],
      capabilities: ["knowledge"],
    });
    expect(detail.collections.map((c) => c.collectionId)).toEqual([collectionId]);
    expect(detail.capabilityScope).toEqual(["knowledge"]);
    expect(detail.channels).toHaveLength(1);
    expect(detail.channels[0]!.mode).toBe("direct_mcp");
    expect(credential!.cleartext!.length).toBeGreaterThan(20);
    expect(credential!.endpoints[0]!.mcpUrl).toContain("/mcp/runtime/");
  });

  it("runs the same gates as the builder — an api-key caller stays inside its ceiling", async () => {
    const caller = await createApiKey({
      name: "smal",
      collectionIds: [],
      capabilities: ["management"],
    });
    const authz = makeAuthzContext({
      actorKind: "api-key",
      actorRef: caller.id,
      ability: abilityForRole("admin"),
    });
    await expect(
      createDirectServiceCommand(authz, {
        name: "För bred",
        collectionIds: [collectionId],
        capabilities: ["knowledge"],
      }),
    ).rejects.toThrow(/outside the minting key/);
  });
});

describe("channel diagnosis", () => {
  it("resolves the wire ceiling, simulates ABAC subjects, and identifies probed bearers", async () => {
    const slug = await draftWithKnowledge();
    const { detail, credential } = await publishServiceChannelCommand(admin(), slug, {
      destination: { kind: "direct_mcp" },
    });
    const channel = detail.channels[0]!;

    // Machine-to-machine view: everything declared is reachable.
    const plain = await diagnoseServiceChannelCommand(admin(), slug, {
      apiKeyId: channel.apiKeyId,
    });
    expect(plain.collections).toHaveLength(1);
    expect(plain.collections[0]).toMatchObject({ reachable: true, reason: "ok" });
    expect(plain.abacActive).toBe(false);

    // ABAC bindings on the channel grant: a subject without the role narrows
    // to nothing (unmappedUserAccess defaults to none).
    await setApiKeyScope(channel.apiKeyId, {
      bindings: [{ claimType: "role", claimValue: "hr", tagKey: "hr-content" }],
    });
    const outsider = await diagnoseServiceChannelCommand(admin(), slug, {
      apiKeyId: channel.apiKeyId,
      subject: { roles: ["ekonomi"], groups: [] },
    });
    expect(outsider.abacActive).toBe(true);
    expect(outsider.collections[0]).toMatchObject({ reachable: false, reason: "clampedEmpty" });

    // Probe: the channel's own bearer vs a foreign one.
    const own = await diagnoseServiceChannelCommand(admin(), slug, {
      apiKeyId: channel.apiKeyId,
      probeBearer: credential!.cleartext!,
    });
    expect(own.probe).toMatchObject({ recognised: true, thisChannel: true, serviceSlug: slug });

    const foreign = await createApiKey({ name: "annan", surfaces: ["mcp"] });
    const other = await diagnoseServiceChannelCommand(admin(), slug, {
      apiKeyId: channel.apiKeyId,
      probeBearer: foreign.cleartext,
    });
    expect(other.probe).toMatchObject({ recognised: true, thisChannel: false, serviceSlug: null });

    const garbage = await diagnoseServiceChannelCommand(admin(), slug, {
      apiKeyId: channel.apiKeyId,
      probeBearer: "ladan_not-a-real-token",
    });
    expect(garbage.probe).toMatchObject({ recognised: false, thisChannel: false });
  });
});

describe("caller-ceiling attenuation on service policy", () => {
  function apiKeyActor(grantId: string): AuthzContext {
    return makeAuthzContext({
      actorKind: "api-key",
      actorRef: grantId,
      ability: abilityForRole("admin"),
    });
  }

  it("an api-key caller cannot declare capabilities beyond its own ceiling", async () => {
    const slug = await draftWithKnowledge();
    const caller = await createApiKey({
      name: "smal admin",
      capabilities: ["knowledge", "management"],
    });
    await expect(
      updateServiceCommand(apiKeyActor(caller.id), slug, {
        capabilities: ["knowledge", "deep_research"],
      }),
    ).rejects.toThrow(/outside the minting key/);
    // Within the ceiling passes.
    const ok = await updateServiceCommand(apiKeyActor(caller.id), slug, {
      capabilities: ["knowledge"],
    });
    expect(ok.capabilityScope).toEqual(["knowledge"]);
  });

  it("an api-key caller cannot attach a collection outside its own ceiling", async () => {
    const slug = await draftWithKnowledge();
    const caller = await createApiKey({
      name: "smal admin",
      collectionIds: [],
      capabilities: ["management"],
    });
    await expect(
      attachServiceCollectionCommand(apiKeyActor(caller.id), slug, { collectionId }),
    ).rejects.toThrow(/outside the minting key/);
  });
});

describe("direct MCP publication", () => {
  it("publishes an inbound-only channel with a one-time credential and no external call", async () => {
    const fetchSpy = vi.fn(async () => {
      throw new Error("direct MCP publish must not call any integration");
    });
    vi.stubGlobal("fetch", fetchSpy);
    const slug = await draftWithKnowledge();

    const { detail, credential } = await publishServiceChannelCommand(admin(), slug, {
      destination: { kind: "direct_mcp" },
    });

    const channel = detail.channels[0]!;
    expect(channel.mode).toBe("direct_mcp");
    expect(channel.publicationTarget).toBeNull();
    expect(channel.lastOperationError).toBeNull();
    expect(await findBindingForGrant(channel.apiKeyId)).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();

    // The show-once credential: the grant's cleartext + resolvable endpoints.
    expect(credential).not.toBeNull();
    expect(credential!.apiKeyId).toBe(channel.apiKeyId);
    expect(credential!.cleartext!.length).toBeGreaterThan(20);
    expect(credential!.endpoints.length).toBeGreaterThan(0);
    expect(credential!.endpoints[0]!.mcpUrl).toContain("/mcp/");

    // Dedicated exact-scope grant, like every publish.
    const grant = await loadApiKeyWithScope(channel.apiKeyId);
    expect(grant?.collectionIds).toEqual(detail.collections.map((c) => c.collectionId));

    // Unpublish revokes the dedicated grant and removes the channel.
    const after = await unpublishServiceChannelCommand(admin(), slug, channel.apiKeyId);
    expect(after.channels).toHaveLength(0);
    const [grantRow] = await db.select().from(apiKey).where(eq(apiKey.id, channel.apiKeyId));
    expect(grantRow?.revokedAt).not.toBeNull();
  });

  it("propagates the knowledge-tag slice: minted at publish, re-stamped on save, cleared on null", async () => {
    const slug = await draftWithKnowledge();
    await updateServiceCommand(admin(), slug, { knowledgeTags: ["bygglov", "avgifter"] });

    // The channel grant is born with the declared avgränsning — not corpus-wide
    // until the first sync.
    const { detail } = await publishServiceChannelCommand(admin(), slug, {
      destination: { kind: "direct_mcp" },
    });
    const channel = detail.channels[0]!;
    const born = await loadApiKeyWithScope(channel.apiKeyId);
    expect(born?.knowledgeTags?.sort()).toEqual(["avgifter", "bygglov"]);

    // A slice edit re-stamps the live channel.
    await updateServiceCommand(admin(), slug, { knowledgeTags: ["bygglov"] });
    const restamped = await loadApiKeyWithScope(channel.apiKeyId);
    expect(restamped?.knowledgeTags).toEqual(["bygglov"]);

    // Clearing the slice clears the grant (null, not an empty array).
    await updateServiceCommand(admin(), slug, { knowledgeTags: null });
    const cleared = await loadApiKeyWithScope(channel.apiKeyId);
    expect(cleared?.knowledgeTags).toBeNull();
  });
});

describe("REST intake on a service channel", () => {
  async function publishedDirectChannel() {
    const slug = await draftWithKnowledge();
    await updateServiceCommand(admin(), slug, { capabilities: ["knowledge", "ingest"] });
    const { detail } = await publishServiceChannelCommand(admin(), slug, {
      destination: { kind: "direct_mcp" },
    });
    const spaceId = detail.collections[0]!.collectionId;
    const [push] = await db
      .insert(dataSource)
      .values({ collectionId: spaceId, kind: "push", name: "Ärendesystemet", slug: "arenden" })
      .returning({ id: dataSource.id });
    return { slug, channel: detail.channels[0]!, pushSourceId: push!.id };
  }

  it("enable: rest surface + push-source assignment; disable: both cleared", async () => {
    const { slug, channel, pushSourceId } = await publishedDirectChannel();

    await setServiceChannelRestIntakeCommand(admin(), slug, {
      apiKeyId: channel.apiKeyId,
      enabled: true,
    });
    const enabled = await loadApiKeyWithScope(channel.apiKeyId);
    expect(enabled!.surfaces).toContain("rest");
    expect(await getApiKeyDataSources(channel.apiKeyId)).toEqual([pushSourceId]);

    await setServiceChannelRestIntakeCommand(admin(), slug, {
      apiKeyId: channel.apiKeyId,
      enabled: false,
    });
    const disabled = await loadApiKeyWithScope(channel.apiKeyId);
    expect(disabled!.surfaces).not.toContain("rest");
    expect(await getApiKeyDataSources(channel.apiKeyId)).toEqual([]);
  });

  it("requires the ingest capability — the push API would reject the bearer without it", async () => {
    const slug = await draftWithKnowledge();
    const { detail } = await publishServiceChannelCommand(admin(), slug, {
      destination: { kind: "direct_mcp" },
    });
    await expect(
      setServiceChannelRestIntakeCommand(admin(), slug, {
        apiKeyId: detail.channels[0]!.apiKeyId,
        enabled: true,
      }),
    ).rejects.toThrow(/ingest/);
  });

  it("refuses a push source outside the service's knowledge", async () => {
    const { slug, channel } = await publishedDirectChannel();
    await expect(
      setServiceChannelRestIntakeCommand(admin(), slug, {
        apiKeyId: channel.apiKeyId,
        enabled: true,
        dataSourceIds: ["99999999-9999-9999-9999-999999999999"],
      }),
    ).rejects.toThrow(/does not feed/);
  });

  it("refuses non-api_key channels — their bearers are never distributed", async () => {
    // Note: a public channel can never carry `ingest` anyway (publish gate);
    // the credential-mode rejection fires first and is what this pins.
    const slug = await draftWithKnowledge();
    const { detail } = await publishServiceChannelCommand(admin(), slug, {
      destination: { kind: "public_mcp" },
    });
    await expect(
      setServiceChannelRestIntakeCommand(admin(), slug, {
        apiKeyId: detail.channels[0]!.apiKeyId,
        enabled: true,
      }),
    ).rejects.toThrow(/distributable bearer/);
  });
});

describe("public MCP publication", () => {
  const PUBLIC_INPUT = { destination: { kind: "public_mcp" } } as const;

  it("publishes an anonymous channel: credential_mode none, URL-only reveal, bearer never handed out", async () => {
    const slug = await draftWithKnowledge();
    const { detail, credential } = await publishServiceChannelCommand(admin(), slug, PUBLIC_INPUT);

    const channel = detail.channels[0]!;
    expect(channel.credentialMode).toBe("none");
    expect(channel.mode).toBe("direct_mcp");
    expect(channel.publicationTarget).toBeNull();

    expect(credential).not.toBeNull();
    expect(credential!.cleartext).toBeNull();
    expect(credential!.endpoints[0]!.mcpUrl).toContain("/mcp/runtime/");
  });

  it("refuses session-intake capabilities — an anonymous surface must not take uploads", async () => {
    const slug = await draftWithKnowledge();
    await updateServiceCommand(admin(), slug, { capabilities: ["knowledge", "file_workbench"] });
    await expect(publishServiceChannelCommand(admin(), slug, PUBLIC_INPUT)).rejects.toThrow(
      /session-intake/,
    );
  });

  it("locks session-intake capabilities while a public channel is live — the gate in reverse", async () => {
    const slug = await draftWithKnowledge();
    await publishServiceChannelCommand(admin(), slug, PUBLIC_INPUT);

    // The sync would re-stamp the anonymous grant with the new set, so the
    // update refuses before any write. Read-shaped bundles stay editable.
    await expect(
      updateServiceCommand(admin(), slug, { capabilities: ["knowledge", "file_workbench"] }),
    ).rejects.toThrow(/live public channel/);
    await expect(
      updateServiceCommand(admin(), slug, { capabilities: ["knowledge", "audio"] }),
    ).rejects.toThrow(/live public channel/);
    const updated = await updateServiceCommand(admin(), slug, {
      capabilities: ["knowledge", "tabular"],
    });
    expect(updated.capabilityScope).toEqual(["knowledge", "tabular"]);

    // Once the public channel is gone the lock lifts.
    const detail = await loadServiceBySlug(slug);
    await unpublishServiceChannelCommand(admin(), slug, detail!.channels[0]!.apiKeyId);
    const reopened = await updateServiceCommand(admin(), slug, {
      capabilities: ["knowledge", "file_workbench"],
    });
    expect(reopened.capabilityScope).toContain("file_workbench");
  });

  it("refuses content classified above public — the space's high-water mark decides", async () => {
    const slug = await draftWithKnowledge();
    const detail = await loadServiceBySlug(slug);
    const spaceId = detail!.collections[0]!.collectionId;
    const [source] = await db
      .insert(dataSource)
      .values({
        collectionId: spaceId,
        kind: "web",
        name: "Intranätet",
        slug: "intranatet",
        sensitivity: "internal",
      })
      .returning({ id: dataSource.id });
    const now = new Date();
    await db.insert(sourceDocument).values({
      collectionId: spaceId,
      dataSourceId: source!.id,
      kind: "web_page",
      externalId: "https://intranet.example.test/",
      title: "Internt dokument",
      uri: "https://intranet.example.test/",
      mimeType: "text/html",
      rawText: "Endast för anställda.",
      contentHash: Buffer.from("internt"),
      status: "ready",
      embeddingModelId,
      indexedAt: now,
      effectiveDate: now,
      sensitivity: "internal",
    });
    await expect(publishServiceChannelCommand(admin(), slug, PUBLIC_INPUT)).rejects.toThrow(
      /internal content/,
    );
  });

  it("never rotates: the enforcement grant's bearer would be a live credential elsewhere", async () => {
    const slug = await draftWithKnowledge();
    const { detail } = await publishServiceChannelCommand(admin(), slug, PUBLIC_INPUT);
    const channel = detail.channels[0]!;
    await expect(rotateServiceChannelCommand(admin(), slug, channel.apiKeyId)).rejects.toThrow(
      /nothing to rotate/,
    );
  });
});

describe("OpenWebUI publication", () => {
  /** Minimal stateful OpenWebUI stub for the model + tool-server flows. */
  function stubOpenWebUi() {
    const models = new Map<string, Record<string, unknown>>();
    let toolServers: Record<string, unknown>[] = [];
    const fn = vi.fn(async (rawUrl: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(init.body as string) : undefined;
      const u = new URL(rawUrl);
      const json = (b: unknown, status = 200) =>
        ({ ok: status < 300, status, text: async () => JSON.stringify(b ?? null) }) as Response;
      if (u.pathname === "/api/v1/models/export") return json([...models.values()]);
      if (u.pathname === "/api/v1/models/base") {
        return json([{ id: "gpt-4o", name: "GPT-4o" }]);
      }
      if (u.pathname === "/api/v1/models/create" && method === "POST") {
        models.set((body as { id: string }).id, body as Record<string, unknown>);
        return json(body);
      }
      if (u.pathname === "/api/v1/models/model" && method === "GET") {
        const model = models.get(u.searchParams.get("id") ?? "");
        return model ? json(model) : json({ detail: "not found" }, 404);
      }
      if (u.pathname === "/api/v1/models/model/update" && method === "POST") {
        const id = u.searchParams.get("id") ?? (body as { id?: string })?.id ?? "";
        const merged = { ...models.get(id), ...(body as Record<string, unknown>), id };
        models.set(id, merged);
        return json(merged);
      }
      if (u.pathname === "/api/v1/configs/tool_servers" && method === "GET") {
        return json({ TOOL_SERVER_CONNECTIONS: toolServers });
      }
      if (u.pathname === "/api/v1/configs/tool_servers" && method === "POST") {
        toolServers =
          (body as { TOOL_SERVER_CONNECTIONS?: Record<string, unknown>[] })
            .TOOL_SERVER_CONNECTIONS ?? [];
        return json({ TOOL_SERVER_CONNECTIONS: toolServers });
      }
      if (u.pathname === "/api/v1/configs/tool_servers/verify" && method === "POST") {
        return json({ ok: true });
      }
      return json({ detail: "not stubbed" }, 404);
    });
    vi.stubGlobal("fetch", fn);
    return { models, getToolServers: () => toolServers };
  }

  it("publishes to a created model preset and tears it back down", async () => {
    const owui = stubOpenWebUi();
    const conn = await createOpenWebUiConnection({
      label: "OWUI",
      baseUrl: "https://owui.example.org",
      adminToken: "owui-admin-token",
    });
    const slug = await draftWithKnowledge();

    const { detail, credential } = await publishServiceChannelCommand(admin(), slug, {
      destination: {
        kind: "integration",
        target: {
          type: "openwebui",
          connectionId: conn.id,
          model: {
            mode: "create",
            id: `ladan-${slug}`,
            name: "Kolada-assistenten",
            baseModelId: "gpt-4o",
          },
        },
        presentation: { integrationLabel: "OpenWebUI", destinationLabel: "Kolada-assistenten" },
      },
    });

    expect(credential).toBeNull();
    const channel = detail.channels[0]!;
    expect(channel.mode).toBe("managed_integration");
    expect(channel.lastOperationError).toBeNull();
    expect(channel.publicationTarget).toMatchObject({ type: "openwebui", connectionId: conn.id });

    // The binding points at the created model, and the model + tool servers landed.
    const binding = await findBindingForGrant(channel.apiKeyId);
    expect(binding?.targetType).toBe("openwebui");
    expect(binding?.targetRef).toBe(`ladan-${slug}`);
    expect(owui.models.has(`ladan-${slug}`)).toBe(true);
    expect(owui.getToolServers().length).toBeGreaterThan(0);

    // Unpublish tears down: channel gone, grant revoked, tool servers removed.
    const after = await unpublishServiceChannelCommand(admin(), slug, channel.apiKeyId);
    expect(after.channels).toHaveLength(0);
    expect(await findBindingForGrant(channel.apiKeyId)).toBeNull();
    expect(owui.getToolServers()).toHaveLength(0);
  });
});

describe("the channel's credential mode", () => {
  afterEach(() => {
    delete process.env.IDJAG_TRUSTED_ISSUER;
    _resetConfigCache();
  });

  it("publishes without any configured endpoint — the runtime URL exists once the row does", async () => {
    // A channel's endpoint is derived from the channel itself — no
    // `mcp_server` row is involved anywhere in the publish path.
    const slug = await draftWithKnowledge();

    const { detail, credential } = await publishServiceChannelCommand(admin(), slug, {
      destination: { kind: "direct_mcp" },
    });
    expect(detail.channels).toHaveLength(1);
    const [row] = await db.select().from(serviceChannel);
    expect(row!.credentialMode).toBe("api_key");
    // The reveal hands out exactly ONE URL: this channel's runtime endpoint.
    expect(credential!.endpoints).toHaveLength(1);
    expect(credential!.endpoints[0]!.mcpUrl).toContain("/mcp/runtime/");
  });

  it("a bearer destination yields an api_key channel", async () => {
    stubEneo();
    const slug = await draftWithKnowledge();
    const { detail } = await publishServiceChannelCommand(
      admin(),
      slug,
      eneoInput("sp1", { assistantId: "as1" }),
    );
    const [channel] = await db.select().from(serviceChannel);
    expect(channel!.credentialMode).toBe("api_key");
    expect(detail.channels[0]!.lastOperationError).toBeNull();
  });

  it("perUserSso on an Eneo destination yields an enterprise_oauth channel", async () => {
    process.env.IDJAG_TRUSTED_ISSUER = "https://idp.example.test";
    _resetConfigCache();
    stubEneo();
    const slug = await draftWithKnowledge();
    const input = eneoInput("sp1", { assistantId: "as1" });

    const { detail } = await publishServiceChannelCommand(admin(), slug, {
      ...input,
      destination: {
        ...input.destination,
        target: { ...(input.destination as { target: object }).target, perUserSso: true },
      },
    } as Parameters<typeof publishServiceChannelCommand>[2]);

    const [channel] = await db.select().from(serviceChannel);
    expect(channel!.credentialMode).toBe("enterprise_oauth");
    expect(detail.channels[0]!.lastOperationError).toBeNull();
  });
});

describe("channel publication state on the stored row", () => {
  it("persists intent before the external call (row exists even when Eneo is down)", async () => {
    stubEneo({ failRegistration: true });
    const slug = await draftWithKnowledge();
    await publishServiceChannelCommand(
      admin(),
      slug,
      eneoInput("55555555-5555-5555-5555-555555555555"),
    );
    const rows = await db.select().from(serviceChannel);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.publicationTarget).not.toBeNull();
    expect(rows[0]!.lastOperationError).toBeTruthy();
  });
});
