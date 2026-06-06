import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { EmbeddingModelV3 } from "@ai-sdk/provider";
import { db } from "@/lib/db/client";
import {
  chunk,
  collection,
  dataSource,
  embeddingModel,
  providerCredential,
  sourceDocument,
} from "@/lib/db/schema";
import { ensurePushDataSourceForCollection } from "@/lib/data-sources/data-sources";
import { splitText } from "@/lib/indexer/chunking";
import { embedAllCached } from "@/lib/indexer/embed-cached";
import { computeEffectiveDate } from "@/lib/mcp/page-dates";
import { enqueueReconcileForCollections } from "@/lib/reconcile/enqueue";
import { embeddingModelForCredential } from "@/lib/providers/ai-sdk-factory";
import { loadProviderCredential } from "@/lib/providers/credentials";
import { rowToEmbeddingPricing } from "@/lib/usage/pricing";
import { recordLlmUsage } from "@/lib/usage/recorder";
import { withLlmSpan } from "@/lib/usage/with-llm-span";

export type UpsertSourceDocumentInput = {
  externalId: string;
  title?: string | null;
  uri?: string | null;
  mimeType?: string;
  text?: string;
  markdown?: string;
  json?: unknown;
  metadata?: Record<string, unknown>;
};

export type UpsertSourceDocumentDeps = {
  embeddingModelFactory?: (credentialId: string, modelName: string) => Promise<EmbeddingModelV3>;
};

export type SourceDocumentPublic = {
  id: string;
  dataSourceId: string;
  collectionId: string;
  externalId: string;
  title: string | null;
  uri: string | null;
  mimeType: string;
  status: "ready" | "failed";
  createdAt: Date;
  updatedAt: Date;
  indexedAt: Date | null;
};

function contentFromInput(input: UpsertSourceDocumentInput): { text: string; mimeType: string } {
  if (input.markdown !== undefined) {
    return { text: input.markdown, mimeType: input.mimeType ?? "text/markdown" };
  }
  if (input.text !== undefined) {
    return { text: input.text, mimeType: input.mimeType ?? "text/plain" };
  }
  return {
    text: JSON.stringify(input.json, null, 2),
    mimeType: input.mimeType ?? "application/json",
  };
}

function contentHash(input: {
  externalId: string;
  title: string | null;
  uri: string | null;
  mimeType: string;
  text: string;
  metadata?: Record<string, unknown>;
}): Buffer {
  return createHash("sha256")
    .update(input.externalId)
    .update("\0")
    .update(input.title ?? "")
    .update("\0")
    .update(input.uri ?? "")
    .update("\0")
    .update(input.mimeType)
    .update("\0")
    .update(input.text)
    .update("\0")
    .update(JSON.stringify(input.metadata ?? {}))
    .digest();
}

async function defaultEmbedderFactory(
  credentialId: string,
  modelName: string,
): Promise<EmbeddingModelV3> {
  const cred = await loadProviderCredential(credentialId);
  if (!cred) throw new Error(`provider_credential ${credentialId} not found`);
  return embeddingModelForCredential(cred, modelName);
}

function publicShape(row: typeof sourceDocument.$inferSelect): SourceDocumentPublic {
  return {
    id: row.id,
    dataSourceId: row.dataSourceId,
    collectionId: row.collectionId,
    externalId: row.externalId,
    title: row.title,
    uri: row.uri,
    mimeType: row.mimeType,
    status: row.status,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    indexedAt: row.indexedAt,
  };
}

/** Stable push source captures funnel into, per collection. */
const CAPTURE_SOURCE_SLUG = "captured-documents";
const CAPTURE_SOURCE_NAME = "Captured documents";

/**
 * Save a document's text into a collection in one call: ensure the collection's
 * dedicated "captured documents" push source, then upsert the document. The
 * external id is content-addressed (sha256 of title ‖ text) so re-capturing the
 * same document is idempotent rather than producing duplicates. This is the
 * file-drop→ingest path for hosts that only surface a file's extracted text to
 * the model (e.g. Eneo) — the model passes the text it can see.
 */
export async function captureDocumentToCollection(
  collectionSlug: string,
  input: { title: string; text: string },
  deps: UpsertSourceDocumentDeps = {},
): Promise<SourceDocumentPublic> {
  const source = await ensurePushDataSourceForCollection(collectionSlug, {
    name: CAPTURE_SOURCE_NAME,
    slug: CAPTURE_SOURCE_SLUG,
  });
  const externalId = createHash("sha256")
    .update(input.title)
    .update("\0")
    .update(input.text)
    .digest("hex");
  return upsertPushDocument(source.id, { externalId, title: input.title, text: input.text }, deps);
}

export async function upsertPushDocument(
  dataSourceId: string,
  input: UpsertSourceDocumentInput,
  deps: UpsertSourceDocumentDeps = {},
): Promise<SourceDocumentPublic> {
  const [ctx] = await db
    .select({
      source: dataSource,
      collectionId: collection.id,
      embeddingModelId: collection.embeddingModelId,
      model: embeddingModel,
      providerKind: providerCredential.kind,
    })
    .from(dataSource)
    .innerJoin(collection, eq(collection.id, dataSource.collectionId))
    .innerJoin(embeddingModel, eq(embeddingModel.id, collection.embeddingModelId))
    .innerJoin(providerCredential, eq(providerCredential.id, embeddingModel.providerCredentialId))
    .where(and(eq(dataSource.id, dataSourceId), eq(dataSource.kind, "push")))
    .limit(1);
  if (!ctx) throw new Error(`push data_source ${dataSourceId} not found`);

  const resolved = contentFromInput(input);
  const rawText = resolved.text.trim();
  if (!rawText) throw new Error("document text is empty");

  const model = ctx.model;
  const embedder = deps.embeddingModelFactory
    ? await deps.embeddingModelFactory(model.providerCredentialId, model.modelName)
    : await defaultEmbedderFactory(model.providerCredentialId, model.modelName);
  const title = input.title ?? null;
  const uri = input.uri ?? null;
  const header = `# ${title ?? input.externalId}\n\n`;
  const chunks = (
    await splitText(rawText, {
      chunkSize: model.chunkSize,
      chunkOverlap: model.chunkOverlap,
    })
  ).map((c) => header + c);
  if (chunks.length === 0) throw new Error("document produced no chunks");

  const startedAt = Date.now();
  const embedResult = await withLlmSpan("push-ingest-embed", async () => {
    const result = await embedAllCached(
      chunks,
      embedder,
      { modelKey: model.seq, passagePrefix: model.passagePrefix },
      "push-ingest-embed",
      { collectionId: ctx.collectionId },
    );
    await recordLlmUsage({
      kind: "embed",
      provider: ctx.providerKind,
      modelKind: "embedding",
      modelId: model.id,
      modelName: model.modelName,
      pricing: rowToEmbeddingPricing(model),
      tokens: { inputTokens: result.inputTokens },
      latencyMs: result.latencyMs,
      attribution: {
        phase: "push-ingest-embed",
        collectionId: ctx.collectionId,
      },
    });
    return result;
  });
  void embedResult;

  const hash = contentHash({
    externalId: input.externalId,
    title,
    uri,
    mimeType: resolved.mimeType,
    text: rawText,
    metadata: input.metadata,
  });

  // Push payloads may carry article / Dublin Core dates in `metadata`; fall
  // back to the write time when they don't (push has no fetch signal).
  const now = new Date();
  const effectiveDate = computeEffectiveDate(input.metadata ?? null, { updatedAt: now });
  const doc = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(sourceDocument)
      .values({
        dataSourceId,
        collectionId: ctx.collectionId,
        kind: "push",
        externalId: input.externalId,
        title,
        uri,
        mimeType: resolved.mimeType,
        rawText,
        metadata: input.metadata ?? null,
        contentHash: hash,
        status: "ready",
        error: null,
        embeddingModelId: model.id,
        updatedAt: now,
        indexedAt: now,
        effectiveDate,
      })
      .onConflictDoUpdate({
        target: [sourceDocument.dataSourceId, sourceDocument.externalId],
        set: {
          title,
          uri,
          mimeType: resolved.mimeType,
          rawText,
          metadata: input.metadata ?? null,
          contentHash: hash,
          status: "ready",
          error: null,
          embeddingModelId: model.id,
          updatedAt: now,
          indexedAt: now,
          effectiveDate,
        },
      })
      .returning();
    if (!row) throw new Error("source_document upsert returned no row");

    await tx.delete(chunk).where(eq(chunk.sourceDocumentId, row.id));
    await tx.insert(chunk).values(
      chunks.map((text, idx) => ({
        sourceDocumentId: row.id,
        embeddingModelId: model.id,
        chunkNo: idx,
        text,
      })),
    );
    return row;
  });

  await enqueueReconcileForCollections([ctx.collectionId]);
  void startedAt;
  return publicShape(doc);
}

export type DeletePushDocumentResult = { kind: "deleted" } | { kind: "not-found" };

export async function deletePushDocument(
  dataSourceId: string,
  externalId: string,
): Promise<DeletePushDocumentResult> {
  const deleted = await db
    .delete(sourceDocument)
    .where(
      and(eq(sourceDocument.dataSourceId, dataSourceId), eq(sourceDocument.externalId, externalId)),
    )
    .returning({ collectionId: sourceDocument.collectionId });
  const row = deleted[0];
  if (!row) return { kind: "not-found" };
  await enqueueReconcileForCollections([row.collectionId]);
  return { kind: "deleted" };
}
