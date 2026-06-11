/**
 * `transcribe-audio` job processor. The billed half of the audio pipeline:
 * ingest only stored the bytes and probed container metadata
 * (`process-file-ingest.ts`); this job — enqueued exclusively by the MCP
 * `transcribe` tool, so the metered provider call is always an explicit,
 * approvable tool call — runs the transcription model and then indexes the
 * transcript through the shared chunk → embed → persist spine so `qa` /
 * `summarize` work over it.
 *
 * State machine on `uploaded_file`: `ready` (untranscribed, claimed to
 * `processing` by the tool) → transcribe + index → `ready` with
 * `transcriptSegments` set, or `failed` with the error. A ready file with
 * non-null `transcriptSegments` is already transcribed — the job no-ops.
 */
import { audioExtractor } from "./extractors/audio";
import { indexExtractionForFile, type ProcessFileIngestDeps } from "./process-file-ingest";
import { s3GetBuffer } from "./storage";
import { loadUploadedFile, updateFileStatus } from "./uploaded-files";
import { recordAudit } from "@/lib/audit/recorder";
import { logger } from "@/lib/logger";
import { assertCostCapAllows, CostCapExceededError } from "@/lib/usage/cost-caps";

export async function processAudioTranscription(
  uploadedFileId: string,
  deps: ProcessFileIngestDeps = {},
): Promise<void> {
  const log = logger.child({ uploadedFileId });

  const file = await loadUploadedFile(uploadedFileId);
  if (!file) {
    log.warn("file row missing; skipping transcription");
    return;
  }
  if (!file.mimeType.startsWith("audio/")) {
    log.warn({ mimeType: file.mimeType }, "transcribe-audio job on non-audio file; skipping");
    return;
  }
  // Already transcribed by an earlier attempt? Don't bill twice.
  if (file.transcriptSegments != null) {
    log.info("file already transcribed; skipping");
    return;
  }

  await updateFileStatus(file.id, { status: "processing" });
  const startedAt = Date.now();

  await recordAudit({
    action: "file.transcribe.start",
    actorKind: "worker",
    actorRef: "file-ingest-worker",
    sessionRef: file.mcpSessionId ?? null,
    targetType: "uploaded_file",
    targetId: file.id,
    params: {
      mimeType: file.mimeType,
      mcpServerId: file.mcpServerId,
      transcriptionModelId: file.transcriptionModelId,
      durationSeconds: file.durationSeconds,
    },
    result: "ok",
  });

  try {
    // Re-check the cost cap at execution time — the tool gates pre-enqueue,
    // but spend may have crossed the cap while the job sat in the queue.
    await assertCostCapAllows("transcription");

    const bytes = deps.rawBytesOverride ?? (await s3GetBuffer(file.storageKey));
    const extraction = await audioExtractor({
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
    });

    if (!extraction.fullMarkdown.trim()) {
      await updateFileStatus(file.id, { status: "failed", error: "empty transcript" });
      log.warn("transcription produced no text");
      await recordAudit({
        action: "file.transcribe.finish",
        actorKind: "worker",
        actorRef: "file-ingest-worker",
        sessionRef: file.mcpSessionId ?? null,
        targetType: "uploaded_file",
        targetId: file.id,
        params: { mimeType: file.mimeType },
        result: "error",
        errorMessage: "empty transcript",
        latencyMs: Date.now() - startedAt,
      });
      return;
    }

    const chunkCount = await indexExtractionForFile(file, extraction, deps);
    if (chunkCount === null) return; // marked failed inside

    log.info(
      { chunks: chunkCount, durationSeconds: extraction.media?.durationSeconds },
      "audio transcription completed",
    );

    await recordAudit({
      action: "file.transcribe.finish",
      actorKind: "worker",
      actorRef: "file-ingest-worker",
      sessionRef: file.mcpSessionId ?? null,
      targetType: "uploaded_file",
      targetId: file.id,
      params: {
        chunks: chunkCount,
        durationSeconds: extraction.media?.durationSeconds ?? null,
        language: extraction.media?.language ?? null,
      },
      result: "ok",
      latencyMs: Date.now() - startedAt,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await updateFileStatus(file.id, { status: "failed", error: message });
    log.error({ err }, "audio transcription failed");
    await recordAudit({
      action: "file.transcribe.finish",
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
    // Cap-exceeded stays failed until the operator raises the cap — return
    // instead of rethrowing so BullMQ doesn't burn its retry attempts on a
    // job that would re-fail against the cached guard anyway. Calling the
    // transcribe tool again after raising the cap restarts it.
    if (err instanceof CostCapExceededError) return;
    throw err;
  }
}
