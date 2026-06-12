import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { EmbeddingModelV3 } from "@ai-sdk/provider";
import { loadConfig } from "@/lib/config";
import { db } from "@/lib/db/client";
import { collection, sourceDocument } from "@/lib/db/schema";
import { getExtractor } from "@/lib/files/extractors";
import { getTabularKind } from "@/lib/files/tabular";
import { performUpload } from "@/lib/files/upload";
import { chunkWithLocators } from "@/lib/files/chunk-with-locators";
import { maskExtractionPii } from "@/lib/pii/mask-extraction";
import { embedAllCached } from "@/lib/indexer/embed-cached";
import { persistFilePage } from "@/lib/indexer/persistence";
import { enqueueReconcileForCollections } from "@/lib/reconcile/enqueue";
import { markSourceDocumentSeenByUrl } from "@/lib/indexer/source-documents";
import { recordCrawlFileOutcome } from "@/lib/sources/crawl-runs";
import { embeddingModelForCredential } from "@/lib/providers/ai-sdk-factory";
import { loadProviderCredential } from "@/lib/providers/credentials";
import { logger } from "@/lib/logger";
import { rowToEmbeddingPricing } from "@/lib/usage/pricing";
import { recordLlmUsage } from "@/lib/usage/recorder";
import { withLlmSpan } from "@/lib/usage/with-llm-span";
import { recordAudit } from "@/lib/audit/recorder";
import type { CrawlFileJobData } from "@/lib/queue/file-ingest-queue";
import type { ProviderKind } from "@/lib/providers/types";

export type ProcessCrawlFileDeps = {
  embeddingModelFactory?: (credentialId: string, modelName: string) => Promise<EmbeddingModelV3>;
  fetchOverride?: (url: string, init?: RequestInit) => Promise<Response>;
};

export async function processCrawlFile(
  data: CrawlFileJobData,
  deps: ProcessCrawlFileDeps = {},
): Promise<void> {
  const log = logger.child({ fileUrl: data.fileUrl, crawlRunId: data.crawlRunId });

  const cfg = loadConfig();
  const maxBytes = cfg.MAX_UPLOAD_BYTES;

  // Tabular links (csv/xlsx) take the dataset path: a collection-owned
  // uploaded_file landed through the push upsert contract, served by the
  // collection dataset tools — never chunked or embedded. Enqueued only when
  // the source's `index_linked_datasets` opt-in is on (see processCrawlRun).
  if (getTabularKind(data.mimeType)) {
    return processCrawlDataset(data, deps);
  }

  const extractor = getExtractor(data.mimeType);
  if (!extractor) {
    log.warn({ mimeType: data.mimeType }, "no extractor for mime type; skipping");
    return;
  }

  // ---- 1. Download file bytes (with conditional GET) -------------------------
  const [existingRow] = await db
    .select({ etag: sourceDocument.etag, lastModified: sourceDocument.lastModified })
    .from(sourceDocument)
    .where(
      and(
        eq(sourceDocument.dataSourceId, data.dataSourceId),
        eq(sourceDocument.externalId, data.fileUrl),
      ),
    )
    .limit(1);

  const headers: Record<string, string> = {};
  if (existingRow?.etag) headers["If-None-Match"] = existingRow.etag;
  if (existingRow?.lastModified) headers["If-Modified-Since"] = existingRow.lastModified;

  const fetcher = deps.fetchOverride ?? fetch;
  let response: Response;
  try {
    response = await fetcher(data.fileUrl, { headers });
  } catch (err) {
    log.error({ err }, "file download failed");
    throw err;
  }

  if (response.status === 304) {
    await markSourceDocumentSeenByUrl(data.dataSourceId, data.fileUrl, data.crawlRunId);
    await recordCrawlFileOutcome(data.crawlRunId, "unchanged");
    log.info("file unchanged (304); bumped fetchedAt");
    return;
  }

  if (!response.ok) {
    log.warn({ status: response.status }, "file download returned non-OK status");
    return;
  }

  const declaredSize = Number(response.headers.get("content-length") ?? "0");
  if (declaredSize > maxBytes) {
    log.warn({ declaredSize, maxBytes }, "file too large; skipping");
    return;
  }

  const arrayBuffer = await response.arrayBuffer();
  if (arrayBuffer.byteLength > maxBytes) {
    log.warn({ size: arrayBuffer.byteLength, maxBytes }, "file too large after download; skipping");
    return;
  }
  if (arrayBuffer.byteLength === 0) {
    log.warn("file download returned empty body; skipping");
    return;
  }
  const bytes = Buffer.from(arrayBuffer);

  // ---- 2. Extract text ------------------------------------------------------
  const extraction = await extractor({
    bytes,
    mimeType: data.mimeType,
    attribution: { collectionId: data.collectionId, crawlRunId: data.crawlRunId },
  });

  if (!extraction.fullMarkdown.trim()) {
    log.info("extraction produced empty markdown; skipping");
    return;
  }

  // ---- 3. Chunk with locators -----------------------------------------------
  // Chunks (and the embeddings below) derive from the MASKED variant; the
  // original markdown persists as rawText with the masked text alongside —
  // see docs/personal-data.md.
  const masked = await maskExtractionPii(extraction);
  const locatedChunks = await chunkWithLocators(masked.segments, {
    chunkSize: data.chunkSize,
    chunkOverlap: data.chunkOverlap,
  });

  const title = data.anchorText || filenameFromUrl(data.fileUrl);
  const chunkHeader = `# ${title}\n\n`;
  const enrichedChunks = locatedChunks.map((c) => ({
    ...c,
    text: chunkHeader + c.text,
  }));

  // ---- 4. Embed -------------------------------------------------------------
  const embedder: EmbeddingModelV3 = deps.embeddingModelFactory
    ? await deps.embeddingModelFactory(data.providerCredentialId, data.modelName)
    : await defaultEmbedderFactory(data.providerCredentialId, data.modelName);

  const embedResult = await withLlmSpan("crawl-file-embed", async () => {
    const r = await embedAllCached(
      enrichedChunks.map((c) => c.text),
      embedder,
      { modelKey: data.modelKey, passagePrefix: data.passagePrefix },
      "crawl-file-embed",
      { crawlRunId: data.crawlRunId, collectionId: data.collectionId },
    );
    await recordLlmUsage({
      kind: "embed",
      provider: data.providerKind as ProviderKind,
      modelKind: "embedding",
      modelId: data.embeddingModelId,
      modelName: data.modelName,
      pricing: rowToEmbeddingPricing({
        pricingCurrency: null,
        inputPricePerMillion: null,
      }),
      tokens: { inputTokens: r.inputTokens },
      latencyMs: r.latencyMs,
      attribution: {
        phase: "crawl-file-embed",
        crawlRunId: data.crawlRunId,
        collectionId: data.collectionId,
      },
    });
    return r;
  });

  // ---- 5. Persist -----------------------------------------------------------
  const contentHash = createHash("sha256").update(extraction.fullMarkdown).digest();

  const etag = response.headers.get("etag") ?? null;
  const lastModified = response.headers.get("last-modified") ?? null;

  const result = await persistFilePage({
    collectionId: data.collectionId,
    dataSourceId: data.dataSourceId,
    crawlRunId: data.crawlRunId,
    page: {
      url: data.fileUrl,
      title,
      rawText: extraction.fullMarkdown,
      maskedText: masked.fullMarkdown !== extraction.fullMarkdown ? masked.fullMarkdown : null,
      contentHash,
      mimeType: data.mimeType,
      linkedFromUrl: data.linkedFromUrl,
      linkedFromTitle: data.linkedFromTitle,
      etag,
      lastModified,
    },
    chunks: enrichedChunks,
    embeddingModelId: data.embeddingModelId,
  });
  const outcome = result.isNew ? "new" : result.contentChanged ? "updated" : "unchanged";
  await recordCrawlFileOutcome(data.crawlRunId, outcome);

  // embedResult populated the Tier-1 cache; vectors reach Tier-2 via reconcile.
  void embedResult;

  // Crawl-file ingest is async and can finish after the crawl run's own
  // reconcile fired, so reconcile this target collection again here.
  await enqueueReconcileForCollections([data.collectionId]);

  log.info(
    {
      sourceDocumentId: result.sourceDocumentId,
      contentChanged: result.contentChanged,
      chunksWritten: result.chunksWritten,
    },
    "crawled file indexed",
  );

  await recordAudit({
    action: "crawl.file.indexed",
    actorKind: "worker",
    actorRef: "file-ingest-worker",
    targetType: "source_document",
    targetId: result.sourceDocumentId,
    params: {
      fileUrl: data.fileUrl,
      mimeType: data.mimeType,
      crawlRunId: data.crawlRunId,
      chunksWritten: result.chunksWritten,
      contentChanged: result.contentChanged,
    },
    result: "ok",
  });
}

/**
 * Crawled-dataset ingest: download the tabular file and land it via
 * `performUpload` keyed on `(dataSourceId, externalId = fileUrl)` — the same
 * upsert contract dataset pulls and binary pushes use, so unchanged bytes
 * are a content-hash no-op and changed bytes replace in place. No
 * conditional GET: dataset files are small CSVs and the hash already gates
 * all downstream work.
 */
async function processCrawlDataset(
  data: CrawlFileJobData,
  deps: ProcessCrawlFileDeps,
): Promise<void> {
  const log = logger.child({ fileUrl: data.fileUrl, crawlRunId: data.crawlRunId, kind: "dataset" });
  const maxBytes = loadConfig().MAX_UPLOAD_BYTES;

  const fetcher = deps.fetchOverride ?? fetch;
  let response: Response;
  try {
    response = await fetcher(data.fileUrl);
  } catch (err) {
    log.error({ err }, "dataset download failed");
    throw err;
  }
  if (!response.ok) {
    log.warn({ status: response.status }, "dataset download returned non-OK status");
    return;
  }
  const declaredSize = Number(response.headers.get("content-length") ?? "0");
  if (declaredSize > maxBytes) {
    log.warn({ declaredSize, maxBytes }, "dataset too large; skipping");
    return;
  }
  const arrayBuffer = await response.arrayBuffer();
  if (arrayBuffer.byteLength > maxBytes || arrayBuffer.byteLength === 0) {
    log.warn({ size: arrayBuffer.byteLength, maxBytes }, "dataset empty or too large; skipping");
    return;
  }

  const [col] = await db
    .select({ slug: collection.slug })
    .from(collection)
    .where(eq(collection.id, data.collectionId))
    .limit(1);
  if (!col) {
    log.warn({ collectionId: data.collectionId }, "collection gone; skipping dataset");
    return;
  }

  const fileName = filenameFromUrl(data.fileUrl);
  const result = await performUpload(
    col.slug,
    new File([new Uint8Array(arrayBuffer)], fileName, { type: data.mimeType }),
    {
      dataSourceId: data.dataSourceId,
      externalId: data.fileUrl,
      linkedFromUrl: data.linkedFromUrl,
    },
  );
  await recordCrawlFileOutcome(data.crawlRunId, result.kind === "unchanged" ? "unchanged" : "new");

  log.info({ uploadedFileId: result.id, kind: result.kind }, "crawled dataset upserted");

  await recordAudit({
    action: "crawl.file.indexed",
    actorKind: "worker",
    actorRef: "file-ingest-worker",
    targetType: "uploaded_file",
    targetId: result.id,
    params: {
      kind: "dataset",
      fileUrl: data.fileUrl,
      mimeType: data.mimeType,
      crawlRunId: data.crawlRunId,
      upsert: result.kind,
    },
    result: "ok",
  });
}

async function defaultEmbedderFactory(
  credentialId: string,
  modelName: string,
): Promise<EmbeddingModelV3> {
  const cred = await loadProviderCredential(credentialId);
  if (!cred) throw new Error(`provider_credential ${credentialId} not found`);
  return embeddingModelForCredential(cred, modelName);
}

function filenameFromUrl(url: string): string {
  try {
    const pathname = new URL(url).pathname;
    const last = pathname.split("/").filter(Boolean).pop();
    return last ? decodeURIComponent(last) : url;
  } catch {
    return url;
  }
}
