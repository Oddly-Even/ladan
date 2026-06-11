/**
 * Universal endpoint materializer — integration coverage.
 *
 * A `kind='universal'` `mcp_server` row keyed by an embedding model must expose
 * the full tool surface over *all* collections of that model, resolved
 * dynamically: the feed / e-service subsets are carved out by resource tag, the
 * model-dependent tools appear only when deployment defaults exist, and the
 * API-key collection ceiling narrows (and drops) retrieval tools the same way it
 * does on template-backed servers. No template / parameterValues on the row.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  providerCredential,
  embeddingModel,
  completionModel,
  transcriptionModel,
  collection,
  resourceTag,
  mcpServer,
} from "@/lib/db/schema";
import { encryptString } from "@/lib/crypto/encryption";
import { addResourceTags } from "@/lib/resource-tags";
import { toolsForMcpServer } from "@/lib/mcp/tool-registry";
import { materializeUniversalServerToolConfigs } from "@/lib/mcp/templates/universal";
import type { ToolContext } from "@/lib/mcp/templates/types";
import "@/mcp-templates";

const PUBLIC_BASE_URL = "http://localhost:3000";
const DIM = 1536;

let credentialId: string;
let embeddingModelId: string;
let completionModelId: string;
let transcriptionModelId: string;
let altCompletionModelId: string;
let altTranscriptionModelId: string;
let knowledgeCollectionId: string;
let feedCollectionId: string;
let eserviceCollectionId: string;
let serverId: string;
let toolCtx: ToolContext;

async function toolNames(
  ceiling?: string[] | null,
  modelOverrides?: { completionModelId: string | null; transcriptionModelId: string | null },
): Promise<string[]> {
  const tools = await toolsForMcpServer(
    serverId,
    toolCtx,
    {},
    { collectionCeiling: ceiling, modelOverrides: modelOverrides ?? null },
  );
  return tools.map((t) => t.name);
}

beforeAll(async () => {
  // This file seeds with beforeAll, not the per-test truncate convention, so
  // it inherits whatever the previous file in this worker DB left behind.
  // The isDefault inserts below collide with a leftover default model
  // (completion_model_one_default is a global unique), so clear the tables
  // this file writes first.
  await db.execute(
    sql`TRUNCATE mcp_server, resource_tag, collection, completion_model, transcription_model, embedding_model, embedding_cache, provider_credential RESTART IDENTITY CASCADE`,
  );

  credentialId = randomUUID();
  await db.insert(providerCredential).values({
    id: credentialId,
    kind: "openai-compatible",
    label: "universal-test",
    baseUrl: "https://llm.example/v1",
    apiKeyEncrypted: encryptString("sk-test"),
    apiKeyPreview: "test",
  });
  embeddingModelId = randomUUID();
  await db.insert(embeddingModel).values({
    id: embeddingModelId,
    name: "universal-embed",
    providerCredentialId: credentialId,
    modelName: "text-embedding-3-small",
    dim: DIM,
    seq: 993001,
  });
  completionModelId = randomUUID();
  await db.insert(completionModel).values({
    id: completionModelId,
    name: "universal-chat",
    providerCredentialId: credentialId,
    modelName: "gpt-4o-mini",
    isDefault: true,
  });
  transcriptionModelId = randomUUID();
  await db.insert(transcriptionModel).values({
    id: transcriptionModelId,
    name: "universal-whisper",
    providerCredentialId: credentialId,
    modelName: "KBLab/kb-whisper-large",
    pricingCurrency: "EUR",
    pricePerMinute: "0.003",
    isDefault: true,
  });
  // Non-default siblings — the per-grant override targets.
  altCompletionModelId = randomUUID();
  await db.insert(completionModel).values({
    id: altCompletionModelId,
    name: "universal-chat-alt",
    providerCredentialId: credentialId,
    modelName: "gpt-4o",
  });
  altTranscriptionModelId = randomUUID();
  await db.insert(transcriptionModel).values({
    id: altTranscriptionModelId,
    name: "universal-whisper-alt",
    providerCredentialId: credentialId,
    modelName: "whisper-1",
  });

  const tag = randomUUID().slice(0, 8);
  knowledgeCollectionId = randomUUID();
  feedCollectionId = randomUUID();
  eserviceCollectionId = randomUUID();
  await db.insert(collection).values([
    {
      id: knowledgeCollectionId,
      slug: `uni-know-${tag}`,
      name: "Universal Knowledge",
      embeddingModelId,
    },
    { id: feedCollectionId, slug: `uni-feed-${tag}`, name: "Universal Feeds", embeddingModelId },
    {
      id: eserviceCollectionId,
      slug: `uni-esvc-${tag}`,
      name: "Universal Eservices",
      embeddingModelId,
    },
  ]);
  await addResourceTags([
    {
      resourceType: "collection",
      resourceId: feedCollectionId,
      key: "feeds",
      label: "Feeds",
      kind: "system",
    },
    {
      resourceType: "collection",
      resourceId: eserviceCollectionId,
      key: "open_eplatform",
      label: "Open ePlatform",
      kind: "system",
    },
  ]);

  serverId = randomUUID();
  await db.insert(mcpServer).values({
    id: serverId,
    slug: `universal-${tag}`,
    name: "Universal endpoint",
    kind: "universal",
    embeddingModelId,
  });
  toolCtx = {
    mcpServerId: serverId,
    mcpServerSlug: `universal-${tag}`,
    publicBaseUrl: PUBLIC_BASE_URL,
    caller: null,
    locale: "sv",
  };
});

afterAll(async () => {
  await db.delete(mcpServer).where(eq(mcpServer.id, serverId));
  const collIds = [knowledgeCollectionId, feedCollectionId, eserviceCollectionId];
  await db.delete(resourceTag).where(inArray(resourceTag.resourceId, collIds));
  await db.delete(collection).where(inArray(collection.id, collIds));
  await db
    .delete(completionModel)
    .where(inArray(completionModel.id, [completionModelId, altCompletionModelId]));
  await db
    .delete(transcriptionModel)
    .where(inArray(transcriptionModel.id, [transcriptionModelId, altTranscriptionModelId]));
  await db.delete(embeddingModel).where(eq(embeddingModel.id, embeddingModelId));
  await db.delete(providerCredential).where(eq(providerCredential.id, credentialId));
});

describe("universal endpoint materializer", () => {
  it("exposes the full tool surface over the model's collections", async () => {
    const names = await toolNames();
    // Retrieval + navigation over all collections of the model.
    expect(names).toEqual(
      expect.arrayContaining([
        "search_knowledge",
        "browse_documents",
        "get_document",
        "list_recent_changes",
        // Model-dependent (a default completion model exists).
        "deep_retrieve",
        "overview",
        // File workbench (defaults present → qa/summarize + audio tools too).
        "ingest_urls",
        "list_files",
        "delete_file",
        "qa",
        "summarize",
        "inspect_table",
        "query_table",
        "transcribe",
        "get_transcript",
        "transcription_status",
        "audio_metadata",
      ]),
    );
    // Tag-carved subsets.
    expect(names).toContain("search_feeds");
    expect(names).toContain("search_eservices");
  });

  it("clamps retrieval tools to the API-key collection ceiling, dropping the ones with no reachable corpus", async () => {
    // Ceiling = only the plain-knowledge collection. The feed / e-service tools
    // are scoped to their tagged collections (not in the ceiling) → dropped.
    const names = await toolNames([knowledgeCollectionId]);
    expect(names).toContain("search_knowledge");
    expect(names).toContain("deep_retrieve");
    expect(names).not.toContain("search_feeds");
    expect(names).not.toContain("search_eservices");
  });

  it("per-grant model overrides land on the materialized tool configs", async () => {
    const configs = await materializeUniversalServerToolConfigs(embeddingModelId, {
      completionModelId: altCompletionModelId,
      transcriptionModelId: altTranscriptionModelId,
    });
    const deepRetrieve = configs.find((c) => c.kind === "deep_retrieve");
    expect(
      (deepRetrieve as { config: { completionModelId: string } } | undefined)?.config
        .completionModelId,
    ).toBe(altCompletionModelId);
    const intake = configs.find((c) => c.kind === "ingest_url");
    expect((intake as { transcriptionModelId?: string } | undefined)?.transcriptionModelId).toBe(
      altTranscriptionModelId,
    );
  });

  it("an override surfaces the gated tools even when NO deployment default exists", async () => {
    // Flip both defaults off — the audio-only-grant case: a deployment that
    // never registered defaults, where the grant's override is the only model.
    await db
      .update(completionModel)
      .set({ isDefault: false })
      .where(eq(completionModel.id, completionModelId));
    await db
      .update(transcriptionModel)
      .set({ isDefault: false })
      .where(eq(transcriptionModel.id, transcriptionModelId));
    try {
      const without = await toolNames();
      expect(without).not.toContain("deep_retrieve");
      expect(without).not.toContain("qa");
      expect(without).not.toContain("transcribe");
      expect(without).not.toContain("get_transcript");
      expect(without).not.toContain("transcription_status");
      expect(without).not.toContain("audio_metadata");

      const withOverrides = await toolNames(null, {
        completionModelId: altCompletionModelId,
        transcriptionModelId: altTranscriptionModelId,
      });
      expect(withOverrides).toContain("deep_retrieve");
      expect(withOverrides).toContain("qa");
      expect(withOverrides).toContain("transcribe");
      expect(withOverrides).toContain("get_transcript");
      expect(withOverrides).toContain("transcription_status");
      expect(withOverrides).toContain("audio_metadata");
    } finally {
      await db
        .update(completionModel)
        .set({ isDefault: true })
        .where(eq(completionModel.id, completionModelId));
      await db
        .update(transcriptionModel)
        .set({ isDefault: true })
        .where(eq(transcriptionModel.id, transcriptionModelId));
    }
  });

  it("a ceiling disjoint from the model's collections drops every retrieval tool but keeps the file workbench", async () => {
    const names = await toolNames([randomUUID()]);
    expect(names).not.toContain("search_knowledge");
    expect(names).not.toContain("search_feeds");
    // qa survives a zero-collection clamp (it can still answer over uploads).
    expect(names).toContain("qa");
    expect(names).toContain("ingest_urls");
  });
});
