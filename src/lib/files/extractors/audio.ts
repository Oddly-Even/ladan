/**
 * Audio extractor: speech-to-text via the server's transcription model.
 * Keeps the `FileExtractor` contract of the PDF/DOCX/text extractors so the
 * downstream pipeline (chunk → embed → search) is unchanged — a transcript is
 * just text with timestamps. Unlike the other extractors it does NOT run at
 * ingest: ingest only probes container metadata (`probeAudioMetadata`); the
 * billed transcription runs in the `transcribe-audio` job the MCP `transcribe`
 * tool enqueues, so the metered provider call is always an explicit,
 * approvable tool call (see `process-audio-transcription.ts`).
 *
 * The transcript text carries inline `[mm:ss]` markers so chunk-level
 * citations keep approximate timing; precise per-segment offsets travel in
 * `ExtractionResult.media` and are persisted on `uploaded_file` for the MCP
 * transcribe tool to return verbatim.
 *
 * Billed per minute of audio (not per token) against the transcription
 * model's pricing — see `recordLlmUsage({ kind: "transcribe" })`.
 */
import { experimental_transcribe as transcribe } from "ai";
import { parseBuffer, type ICommonTagsResult } from "music-metadata";
import type {
  AudioMetadata,
  FileExtractor,
  ExtractedSegment,
  RawTranscription,
  TranscriptSegment,
} from "../extract";
import { loadConfig } from "@/lib/config";
import { transcriptionModelForCredential } from "@/lib/providers/ai-sdk-factory";
import { loadProviderCredential } from "@/lib/providers/credentials";
import { resolveTranscriptionModel } from "@/lib/providers/transcription-models";
import { recordLlmUsage } from "@/lib/usage/recorder";
import { logger } from "@/lib/logger";

/**
 * True for the error `AbortSignal.timeout` raises (possibly SDK-wrapped).
 * A bare DOMException is not `instanceof Error` in Node, so this walks the
 * cause chain by `name` instead.
 */
export function isTimeoutError(err: unknown): boolean {
  let node: unknown = err;
  for (let depth = 0; node != null && depth < 4; depth++) {
    const name = (node as { name?: unknown }).name;
    if (name === "TimeoutError" || name === "AbortError") return true;
    node = (node as { cause?: unknown }).cause;
  }
  return false;
}

/** "73" → "1:13"; ">= 1h" → "1:01:13". */
export function formatTimestamp(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return hh > 0 ? `${hh}:${pad(mm)}:${pad(ss)}` : `${mm}:${pad(ss)}`;
}

/** Flatten the handful of common ID3/Vorbis tags worth surfacing, dropping empties. */
function pickCommonTags(common: ICommonTagsResult): Record<string, string | number> | null {
  const out: Record<string, string | number> = {};
  if (common.title) out.title = common.title;
  if (common.artist) out.artist = common.artist;
  if (common.album) out.album = common.album;
  if (typeof common.year === "number") out.year = common.year;
  const genre = common.genre?.[0];
  if (genre) out.genre = genre;
  if (common.date) out.date = common.date;
  return Object.keys(out).length > 0 ? out : null;
}

/**
 * Probe the container for technical metadata (duration/codec/bitrate/…),
 * locally and for free — independent of the transcription provider. Runs at
 * ingest so `audio_metadata` works before (and without) transcription.
 * Best-effort: a parse failure (odd/corrupt file) returns null, never throws.
 */
export async function probeAudioMetadata(
  bytes: Buffer,
  mimeType: string,
): Promise<AudioMetadata | null> {
  try {
    const probed = await parseBuffer(bytes, { mimeType });
    return {
      container: probed.format.container ?? null,
      codec: probed.format.codec ?? null,
      durationSeconds: probed.format.duration ?? null,
      bitrate: probed.format.bitrate ?? null,
      sampleRate: probed.format.sampleRate ?? null,
      numberOfChannels: probed.format.numberOfChannels ?? null,
      lossless: probed.format.lossless ?? null,
      tags: pickCommonTags(probed.common),
    };
  } catch {
    return null;
  }
}

/**
 * Curated diagnostic for a provider response the SDK rejected — enough to take
 * to the provider (endpoint, HTTP status, which fields failed validation and
 * why) WITHOUT dumping the response body, which contains the transcript.
 * The AI SDK chain is APICallError → TypeValidationError → ZodError; the zod
 * issues carry path/code/message ("Expected number, received string"), never
 * the spoken content.
 */
export function providerResponseDiagnostic(err: unknown): Record<string, unknown> {
  const e = err as {
    message?: unknown;
    statusCode?: unknown;
    url?: unknown;
    responseBody?: unknown;
    cause?: unknown;
  };
  let validationIssues: unknown = null;
  let node: unknown = e.cause;
  for (let depth = 0; depth < 4 && node; depth++) {
    const issues = (node as { issues?: unknown }).issues;
    if (Array.isArray(issues)) {
      validationIssues = issues.slice(0, 10).map((i) => {
        const it = i as { path?: unknown[]; code?: unknown; message?: unknown };
        return {
          path: Array.isArray(it.path) ? it.path.join(".") : "",
          code: it.code,
          message: it.message,
        };
      });
      break;
    }
    node = (node as { cause?: unknown }).cause;
  }
  return {
    providerError: typeof e.message === "string" ? e.message : String(err),
    statusCode: typeof e.statusCode === "number" ? e.statusCode : null,
    url: typeof e.url === "string" ? e.url : null,
    responseBytes: typeof e.responseBody === "string" ? e.responseBody.length : null,
    validationIssues,
  };
}

/**
 * Recover a transcription from a response the SDK rejected. The AI SDK's
 * `APICallError` (and its causes) carry the raw `responseBody`/`text`; when it
 * parses as Whisper-style JSON with a transcript, the billed work is already
 * done — re-calling the provider would pay for it twice. Returns null when
 * nothing usable is in the error.
 */
export function salvageTranscription(err: unknown): RawTranscription | null {
  const e = err as { responseBody?: unknown; text?: unknown; cause?: unknown };
  const body =
    typeof e?.responseBody === "string"
      ? e.responseBody
      : typeof e?.text === "string"
        ? e.text
        : typeof (e?.cause as { text?: unknown })?.text === "string"
          ? ((e.cause as { text: string }).text ?? null)
          : null;
  if (!body || !body.trim()) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const o = parsed as {
    text?: unknown;
    language?: unknown;
    duration?: unknown;
    segments?: unknown;
  };
  if (typeof o.text !== "string" || !o.text.trim()) return null;
  const segments = Array.isArray(o.segments)
    ? o.segments.flatMap((s) => {
        const seg = s as { text?: unknown; start?: unknown; end?: unknown };
        return typeof seg.text === "string" &&
          typeof seg.start === "number" &&
          typeof seg.end === "number"
          ? [{ text: seg.text, startSecond: seg.start, endSecond: seg.end }]
          : [];
      })
    : [];
  return {
    text: o.text,
    segments,
    ...(typeof o.language === "string" ? { language: o.language } : {}),
    ...(typeof o.duration === "number" ? { durationInSeconds: o.duration } : {}),
  };
}

export const audioExtractor: FileExtractor = async ({
  bytes,
  mimeType,
  attribution,
  transcriptionModelId,
  transcribeOverride,
}) => {
  // Per-server model, stamped on the uploaded_file row at upload. No silent
  // fallback to a deployment default — a missing id means the audio-
  // transcription server is misconfigured.
  if (!transcriptionModelId) {
    throw new Error(
      "no transcription model configured for this server — set a Transcription model on the audio-transcription server (under its parameters) before ingesting audio",
    );
  }
  const resolved = await resolveTranscriptionModel(transcriptionModelId);

  // Resolve the credential + AI SDK model only when actually calling the
  // provider — tests inject `transcribeOverride` and skip the network entirely
  // (but model resolution + usage recording below stay real).
  const callTranscribe =
    transcribeOverride ??
    (async (audioBytes: Buffer) => {
      const cred = await loadProviderCredential(resolved.providerCredentialId);
      if (!cred) {
        throw new Error(`provider_credential ${resolved.providerCredentialId} not found`);
      }
      const model = transcriptionModelForCredential(cred, resolved.modelName);
      // Bounded per call: a provider that accepts the upload and never answers
      // must become a normal failure, not a worker slot held forever.
      const timeoutMs = loadConfig().TRANSCRIBE_TIMEOUT_MS;
      // Without providerOptions the AI SDK sends NO response_format at all, so
      // Whisper-compatible endpoints answer plain `{text}` and the transcript
      // collapses to one whole-clip [0:00] segment. Naming the options makes
      // the SDK request `verbose_json` + segment-level timestamps.
      try {
        return await transcribe({
          model,
          audio: audioBytes,
          providerOptions: { openai: { timestampGranularities: ["segment"] } },
          abortSignal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        // A timeout is an availability problem, not a response-shape problem —
        // the salvage/format-fallback below would just hang against the same
        // provider for another full timeout.
        if (isTimeoutError(err)) {
          throw new Error(
            `transcription timed out after ${Math.round(timeoutMs / 1000)}s (provider ${resolved.modelName} accepted the request but never answered)`,
            { cause: err },
          );
        }
        // Some OpenAI-compatible hosts answer `verbose_json` in a shape the
        // SDK's response schema rejects ("Invalid JSON response") even though
        // the body carries the finished — and billed — transcript. Salvage it
        // from the error before even thinking about a second provider call.
        // The diagnostic (status, endpoint, exact failing fields) is what you
        // hand the provider to get their response shape fixed.
        const diagnostic = providerResponseDiagnostic(err);
        const salvaged = salvageTranscription(err);
        if (salvaged) {
          logger.warn(
            { modelName: resolved.modelName, ...diagnostic },
            "transcription provider returned a verbose_json response the SDK rejected — transcript salvaged from the response body; report validationIssues to the provider",
          );
          return salvaged;
        }
        // No usable body → one retry with the provider's default format.
        // Costs the segment timestamps (whole-clip fallback), not the words.
        logger.warn(
          { modelName: resolved.modelName, ...diagnostic },
          "verbose_json transcription failed with no salvageable body; retrying with provider default format",
        );
        return await transcribe({
          model,
          audio: audioBytes,
          abortSignal: AbortSignal.timeout(timeoutMs),
        });
      }
    });

  const startedAt = Date.now();
  let result: RawTranscription;
  try {
    result = await callTranscribe(bytes);
  } catch (err) {
    // Record the failed (but possibly billed) call before bubbling up so the
    // ingest worker can mark the file failed.
    await recordLlmUsage({
      kind: "transcribe",
      provider: resolved.providerKind,
      modelKind: "transcription",
      modelId: resolved.transcriptionModelId,
      modelName: resolved.modelName,
      pricing: resolved.pricing,
      tokens: {},
      audioSeconds: null,
      latencyMs: Date.now() - startedAt,
      attribution: { phase: "file-ingest-transcribe", ...attribution },
      error: err instanceof Error ? err.message : String(err),
    });
    throw err;
  }

  let segments: TranscriptSegment[] = result.segments
    .map((s) => ({ start: s.startSecond, end: s.endSecond, text: s.text.trim() }))
    .filter((s) => s.text);

  // Some transcription endpoints return the full text but no time-coded
  // segments (e.g. a Whisper-compatible API answering with plain `{text}`
  // instead of `verbose_json`). Emit one whole-clip segment so the transcript
  // stays renderable — the transcribe tool + viewer read from segments.
  if (segments.length === 0 && result.text.trim()) {
    segments = [{ start: 0, end: result.durationInSeconds ?? 0, text: result.text.trim() }];
  }

  // Re-probe the container alongside transcription — duration from the
  // container is authoritative over what the provider reports.
  const audioMetadata: AudioMetadata | null = await probeAudioMetadata(bytes, mimeType);

  // Authoritative duration: probed container > transcription provider > last
  // segment's end. The provider frequently omits duration entirely.
  const durationSeconds =
    audioMetadata?.durationSeconds ??
    result.durationInSeconds ??
    (segments.length ? segments[segments.length - 1]!.end : null);

  await recordLlmUsage({
    kind: "transcribe",
    provider: resolved.providerKind,
    modelKind: "transcription",
    modelId: resolved.transcriptionModelId,
    modelName: resolved.modelName,
    pricing: resolved.pricing,
    tokens: {},
    audioSeconds: durationSeconds != null ? Math.round(durationSeconds) : null,
    latencyMs: Date.now() - startedAt,
    attribution: { phase: "file-ingest-transcribe", ...attribution },
  });

  // One extractor segment per transcript segment, each prefixed with its start
  // timestamp so the inline marker survives chunking. When the provider returns
  // no segments, fall back to the whole transcript as a single block.
  const extractedSegments: ExtractedSegment[] = segments.length
    ? segments
        .filter((s) => s.text)
        .map((s) => ({ markdown: `[${formatTimestamp(s.start)}] ${s.text}` }))
    : result.text.trim()
      ? [{ markdown: result.text.trim() }]
      : [];

  return {
    fullMarkdown: extractedSegments.map((s) => s.markdown).join("\n\n"),
    pageCount: null,
    segments: extractedSegments,
    media: {
      language: result.language ?? null,
      audioMetadata,
      durationSeconds: durationSeconds != null ? Math.round(durationSeconds) : null,
      segments,
    },
  };
};
