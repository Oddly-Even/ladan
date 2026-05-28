import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import type { EmbeddingModelV3 } from "@ai-sdk/provider";
import { loadConfig } from "@/lib/config";
import { db } from "@/lib/db/client";
import { collectionSource, page } from "@/lib/db/schema";
import { getExtractor } from "@/lib/files/extractors";
import { chunkWithLocators } from "@/lib/files/chunk-with-locators";
import { embedAllCached } from "@/lib/indexer/embed-cached";
import { persistFilePage } from "@/lib/indexer/persistence";
import { enqueueReconcileForCollections } from "@/lib/reconcile/enqueue";
import { markSourcePage } from "@/lib/indexer/source-pages";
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

  const extractor = getExtractor(data.mimeType);
  if (!extractor) {
    log.warn({ mimeType: data.mimeType }, "no extractor for mime type; skipping");
    return;
  }

  // ---- 1. Download file bytes (with conditional GET) -------------------------
  const [existingRow] = await db
    .select({ etag: page.etag, lastModified: page.lastModified })
    .from(page)
    .where(eq(page.url, data.fileUrl))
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
    const [existingPage] = await db
      .update(page)
      .set({ fetchedAt: new Date() })
      .where(eq(page.url, data.fileUrl))
      .returning({ id: page.id });
    if (existingPage) {
      await markSourcePage(data.crawlSourceId, existingPage.id, data.crawlRunId);
    }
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
  const extraction = await extractor(bytes);

  if (!extraction.fullMarkdown.trim()) {
    log.info("extraction produced empty markdown; skipping");
    return;
  }

  // ---- 3. Chunk with locators -----------------------------------------------
  const locatedChunks = await chunkWithLocators(extraction.segments, {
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
      { crawlRunId: data.crawlRunId },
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
      attribution: { phase: "crawl-file-embed", crawlRunId: data.crawlRunId },
    });
    return r;
  });

  // ---- 5. Persist -----------------------------------------------------------
  const contentHash = createHash("sha256").update(extraction.fullMarkdown).digest();

  const etag = response.headers.get("etag") ?? null;
  const lastModified = response.headers.get("last-modified") ?? null;

  const result = await persistFilePage({
    page: {
      url: data.fileUrl,
      title,
      rawText: extraction.fullMarkdown,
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
  // embedResult populated the Tier-1 cache; vectors reach Tier-2 via reconcile.
  void embedResult;

  await markSourcePage(data.crawlSourceId, result.pageId, data.crawlRunId);

  // Crawl-file ingest is async and can finish after the crawl run's own
  // reconcile fired, so reconcile this source's collections again here.
  const linkedCollections = await db
    .select({ collectionId: collectionSource.collectionId })
    .from(collectionSource)
    .where(eq(collectionSource.crawlSourceId, data.crawlSourceId));
  await enqueueReconcileForCollections(linkedCollections.map((r) => r.collectionId));

  log.info(
    {
      pageId: result.pageId,
      contentChanged: result.contentChanged,
      chunksWritten: result.chunksWritten,
    },
    "crawled file indexed",
  );

  await recordAudit({
    action: "crawl.file.indexed",
    actorKind: "worker",
    actorRef: "file-ingest-worker",
    targetType: "page",
    targetId: result.pageId,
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
