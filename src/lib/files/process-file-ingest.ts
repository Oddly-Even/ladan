/**
 * File ingestion orchestrator. Called from the BullMQ worker
 * (`src/workers/file-ingest.ts`) and directly from integration tests with
 * deterministic embedder injection.
 *
 * Pipeline:
 *   1. Load `uploaded_file` row → mark `processing`.
 *   2. Resolve EmbeddingModel + provider credential → embedder.
 *   3. Stream the file bytes from S3.
 *   4. Run the mime-specific extractor → `ExtractionResult`.
 *   5. Chunk with locators using the model's chunkSize/overlap.
 *   6. Embed all chunks.
 *   7. Single-transaction persist: chunk rows + chunk_embedding_{dim}.
 *   8. Mark `ready` with extractedMarkdown + pageCount.
 *
 * On any exception: mark `failed` with a truncated error message. Throws
 * upward too so BullMQ records the failure for the operator.
 */
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import type { EmbeddingModelV3 } from "@ai-sdk/provider";
import { db } from "@/lib/db/client";
import { embeddingModel, providerCredential } from "@/lib/db/schema";
import { embedAllCached } from "@/lib/indexer/embed-cached";
import { enqueueReconcileForCollections } from "@/lib/reconcile/enqueue";
import { embeddingModelForCredential } from "@/lib/providers/ai-sdk-factory";
import { loadProviderCredential } from "@/lib/providers/credentials";
import { logger } from "@/lib/logger";
import { rowToEmbeddingPricing } from "@/lib/usage/pricing";
import { recordLlmUsage } from "@/lib/usage/recorder";
import { withLlmSpan } from "@/lib/usage/with-llm-span";
import { recordAudit } from "@/lib/audit/recorder";
import { ensureManualUploadDataSourceForCollection } from "@/lib/data-sources/data-sources";
import { getExtractor } from "./extractors";
import { probeAudioMetadata } from "./extractors/audio";
import type { ExtractionResult, TranscribeFn } from "./extract";
import { createImageSink, type ImageSink } from "./asset-store";
import { embeddableText } from "./image-rewrite";
import { getTabularKind } from "./tabular";
import { processTabularIngest } from "./tabular/process-tabular-ingest";
import { chunkWithLocators } from "./chunk-with-locators";
import { maskExtractionPii } from "@/lib/pii/mask-extraction";
import { persistFileChunks } from "./persistence";
import { s3GetBuffer } from "./storage";
import { loadUploadedFile, updateFileStatus, type UploadedFileRow } from "./uploaded-files";

export type ProcessFileIngestDeps = {
  /** Inject a deterministic embedder in tests. */
  embeddingModelFactory?: (credentialId: string, modelName: string) => Promise<EmbeddingModelV3>;
  /** Inject the raw bytes (skips the S3 fetch). For tests + future callers
   *  who already have the bytes in memory. */
  rawBytesOverride?: Buffer;
  /** Stub the audio transcription network call (tests). Model resolution +
   *  usage recording stay real; only the provider request is replaced. */
  transcribeOverride?: TranscribeFn;
  /** Inject an in-memory image sink in tests (skips S3 + the file_asset writes). */
  imageSinkOverride?: ImageSink;
};

export async function processFileIngest(
  uploadedFileId: string,
  deps: ProcessFileIngestDeps = {},
): Promise<void> {
  const log = logger.child({ uploadedFileId });

  const file = await loadUploadedFile(uploadedFileId);
  if (!file) {
    log.warn("file row missing; skipping ingest");
    return;
  }

  // Already processed by an earlier attempt? Don't redo work.
  if (file.status === "ready") {
    log.info("file already ready; skipping");
    return;
  }

  // Tabular files (csv/xlsx) skip the chunk+embed pipeline — they go through
  // the SQL-backed path that caches schema/sample into tabular_metadata.
  if (getTabularKind(file.mimeType)) {
    await processTabularIngest(uploadedFileId);
    return;
  }

  // Audio: ingest only stores the bytes and probes container metadata (local,
  // free). The billed transcription — and the chunk+embed indexing of the
  // transcript — runs in the `transcribe-audio` job the MCP transcribe tool
  // enqueues, so the metered provider call is always an explicit, approvable
  // tool call. See process-audio-transcription.ts.
  if (file.mimeType.startsWith("audio/")) {
    await probeAudioIngest(file, deps);
    return;
  }

  const extractor = getExtractor(file.mimeType);
  if (!extractor) {
    await updateFileStatus(file.id, {
      status: "failed",
      error: `unsupported mime type: ${file.mimeType}`,
    });
    throw new Error(`unsupported mime type: ${file.mimeType}`);
  }

  await updateFileStatus(file.id, { status: "processing" });
  const startedAt = Date.now();

  await recordAudit({
    action: "file.ingest.start",
    actorKind: "worker",
    actorRef: "file-ingest-worker",
    sessionRef: file.mcpSessionId ?? null,
    targetType: "uploaded_file",
    targetId: file.id,
    params: {
      mimeType: file.mimeType,
      collectionId: file.collectionId,
      mcpServerId: file.mcpServerId,
    },
    result: "ok",
  });

  try {
    // ---- 2. Fetch bytes --------------------------------------------------
    const bytes = deps.rawBytesOverride ?? (await s3GetBuffer(file.storageKey));

    // ---- 3. Extract ------------------------------------------------------
    // Image-bearing extractors (docx/pdf/markdown) rehost embedded images to S3
    // through this sink and rewrite the markdown to signed asset URLs.
    const imageSink =
      deps.imageSinkOverride ??
      createImageSink({ uploadedFileId: file.id, parentStorageKey: file.storageKey });
    const extraction = await extractor({
      bytes,
      mimeType: file.mimeType,
      attribution: {
        uploadedFileId: file.id,
        collectionId: file.collectionId,
        mcpServerId: file.mcpServerId,
        mcpSessionId: file.mcpSessionId,
      },
      transcriptionModelId: file.transcriptionModelId,
      transcribeOverride: deps.transcribeOverride,
      imageSink,
    });
    if (!extraction.fullMarkdown.trim()) {
      await updateFileStatus(file.id, {
        status: "failed",
        error: "no extractable text",
      });
      log.warn("no extractable text in file");
      return;
    }

    // ---- 4. Chunk + embed + persist + finalize ---------------------------
    const chunkCount = await indexExtractionForFile(file, extraction, deps);
    if (chunkCount === null) return; // marked failed inside

    log.info({ chunks: chunkCount, pageCount: extraction.pageCount }, "file ingest completed");

    await recordAudit({
      action: "file.ingest.finish",
      actorKind: "worker",
      actorRef: "file-ingest-worker",
      sessionRef: file.mcpSessionId ?? null,
      targetType: "uploaded_file",
      targetId: file.id,
      params: {
        chunks: chunkCount,
        pageCount: extraction.pageCount,
      },
      result: "ok",
      latencyMs: Date.now() - startedAt,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await updateFileStatus(file.id, { status: "failed", error: message });
    log.error({ err }, "file ingest failed");
    await recordAudit({
      action: "file.ingest.finish",
      actorKind: "worker",
      actorRef: "file-ingest-worker",
      sessionRef: file.mcpSessionId ?? null,
      targetType: "uploaded_file",
      targetId: file.id,
      params: { mimeType: file.mimeType },
      result: "error",
      errorMessage: message.slice(0, 1000),
      latencyMs: Date.now() - startedAt,
    });
    throw err;
  }
}

/**
 * Chunk → embed → persist → finalize-ready (+ reconcile) for an extraction
 * result. Shared by the generic ingest above and the `transcribe-audio` job
 * (`process-audio-transcription.ts`), which produces its extraction later than
 * ingest. Returns the chunk count, or null when the file was marked `failed`
 * (no chunkable segments).
 */
export async function indexExtractionForFile(
  file: UploadedFileRow,
  extraction: ExtractionResult,
  deps: ProcessFileIngestDeps = {},
): Promise<number | null> {
  // Chunks and embeddings derive from the MASKED variant; the original
  // markdown persists unmodified (rawText, extracted_markdown) with the
  // masked text alongside — see docs/personal-data.md.
  const masked = await maskExtractionPii(extraction);

  // ---- Resolve embedder ---------------------------------------------------
  const [resolved] = await db
    .select({ model: embeddingModel, providerKind: providerCredential.kind })
    .from(embeddingModel)
    .innerJoin(providerCredential, eq(providerCredential.id, embeddingModel.providerCredentialId))
    .where(eq(embeddingModel.id, file.embeddingModelId))
    .limit(1);
  if (!resolved) throw new Error(`embedding_model ${file.embeddingModelId} not found`);
  const model = resolved.model;
  const providerKind = resolved.providerKind;

  const embedder: EmbeddingModelV3 = deps.embeddingModelFactory
    ? await deps.embeddingModelFactory(model.providerCredentialId, model.modelName)
    : await defaultEmbedderFactory(model.providerCredentialId, model.modelName);

  // ---- Chunk ----------------------------------------------------------
  const chunks = await chunkWithLocators(masked.segments, {
    chunkSize: model.chunkSize,
    chunkOverlap: model.chunkOverlap,
  });

  if (chunks.length === 0) {
    await updateFileStatus(file.id, {
      status: "failed",
      error: "extractor produced no chunkable segments",
    });
    return null;
  }

  // ---- Embed ----------------------------------------------------------
  // Embed a cleaned variant of each chunk (image markdown collapsed to its
  // alt text) so signed asset URLs don't pollute the vector — but keep the
  // cache keyed on the persisted `chunk.text` (the exact key the reconcile
  // worker recomputes). The persisted text retains the inline `![alt](url)`
  // so search hosts can still render images.
  const embedResult = await withLlmSpan("file-ingest-embed", async () => {
    const r = await embedAllCached(
      chunks.map((c) => c.text),
      embedder,
      { modelKey: model.seq, passagePrefix: model.passagePrefix },
      "file-ingest-embed",
      {
        uploadedFileId: file.id,
        collectionId: file.collectionId,
        mcpServerId: file.mcpServerId,
        mcpSessionId: file.mcpSessionId,
      },
      {},
      chunks.map((c) => embeddableText(c.text)),
    );
    await recordLlmUsage({
      kind: "embed",
      provider: providerKind,
      modelKind: "embedding",
      modelId: model.id,
      modelName: model.modelName,
      pricing: rowToEmbeddingPricing(model),
      tokens: { inputTokens: r.inputTokens },
      latencyMs: r.latencyMs,
      attribution: {
        phase: "file-ingest-embed",
        uploadedFileId: file.id,
        collectionId: file.collectionId,
        mcpServerId: file.mcpServerId,
        mcpSessionId: file.mcpSessionId,
      },
    });
    return r;
  });

  // ---- Persist --------------------------------------------------------
  // embedResult populated the Tier-1 cache; vectors reach Tier-2 via reconcile.
  void embedResult;
  const manualUploadSource = file.collectionId
    ? await ensureManualUploadDataSourceForCollection({ collectionId: file.collectionId })
    : null;
  await persistFileChunks({
    uploadedFileId: file.id,
    collectionId: file.collectionId,
    dataSourceId: manualUploadSource?.id ?? null,
    fileName: file.name,
    mimeType: file.mimeType,
    rawText: extraction.fullMarkdown,
    maskedText: masked.fullMarkdown !== extraction.fullMarkdown ? masked.fullMarkdown : null,
    contentHash: createHash("sha256").update(extraction.fullMarkdown).digest(),
    chunks,
    embeddingModelId: model.id,
    authorityTier: file.authorityTier,
    sensitivity: file.sensitivity,
  });

  // ---- Finalize -------------------------------------------------------
  await updateFileStatus(file.id, {
    status: "ready",
    extractedMarkdown: extraction.fullMarkdown,
    pageCount: extraction.pageCount,
    transcriptSegments: extraction.media?.segments ?? null,
    transcriptLanguage: extraction.media?.language ?? null,
    durationSeconds: extraction.media?.durationSeconds ?? null,
    audioMetadata: extraction.media?.audioMetadata ?? null,
  });

  // Collection-owned files feed Tier-2; session/host MCP files have no
  // collection and are searched directly over Tier-1, so skip reconcile.
  if (file.collectionId) {
    await enqueueReconcileForCollections([file.collectionId]);
  }

  return chunks.length;
}

/**
 * Ingest-time handling for audio: store-and-probe only. Marks the file `ready`
 * with the probed container metadata; the transcript fields stay null until
 * the `transcribe-audio` job fills them (null `transcriptSegments` on a ready
 * audio file ⇔ not yet transcribed).
 */
async function probeAudioIngest(file: UploadedFileRow, deps: ProcessFileIngestDeps): Promise<void> {
  const log = logger.child({ uploadedFileId: file.id });
  await updateFileStatus(file.id, { status: "processing" });
  const startedAt = Date.now();
  await recordAudit({
    action: "file.ingest.start",
    actorKind: "worker",
    actorRef: "file-ingest-worker",
    sessionRef: file.mcpSessionId ?? null,
    targetType: "uploaded_file",
    targetId: file.id,
    params: {
      mimeType: file.mimeType,
      collectionId: file.collectionId,
      mcpServerId: file.mcpServerId,
    },
    result: "ok",
  });
  try {
    const bytes = deps.rawBytesOverride ?? (await s3GetBuffer(file.storageKey));
    const audioMetadata = await probeAudioMetadata(bytes, file.mimeType);
    await updateFileStatus(file.id, {
      status: "ready",
      extractedMarkdown: "",
      pageCount: null,
      audioMetadata,
      durationSeconds:
        audioMetadata?.durationSeconds != null ? Math.round(audioMetadata.durationSeconds) : null,
    });
    log.info("audio ingest completed (probe only — transcription awaits the transcribe tool)");
    await recordAudit({
      action: "file.ingest.finish",
      actorKind: "worker",
      actorRef: "file-ingest-worker",
      sessionRef: file.mcpSessionId ?? null,
      targetType: "uploaded_file",
      targetId: file.id,
      params: { mimeType: file.mimeType, probed: audioMetadata != null },
      result: "ok",
      latencyMs: Date.now() - startedAt,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await updateFileStatus(file.id, { status: "failed", error: message });
    log.error({ err }, "audio ingest failed");
    await recordAudit({
      action: "file.ingest.finish",
      actorKind: "worker",
      actorRef: "file-ingest-worker",
      sessionRef: file.mcpSessionId ?? null,
      targetType: "uploaded_file",
      targetId: file.id,
      params: { mimeType: file.mimeType },
      result: "error",
      errorMessage: message.slice(0, 1000),
      latencyMs: Date.now() - startedAt,
    });
    throw err;
  }
}

async function defaultEmbedderFactory(
  credentialId: string,
  modelName: string,
): Promise<EmbeddingModelV3> {
  const cred = await loadProviderCredential(credentialId);
  if (!cred) throw new Error(`provider_credential ${credentialId} not found`);
  return embeddingModelForCredential(cred, modelName);
}

/**
 * Compute content hash from raw bytes — used at upload time before insert
 * so the column has a value from the start.
 */
export function fileContentHash(bytes: Buffer): Buffer {
  return createHash("sha256").update(bytes).digest();
}
