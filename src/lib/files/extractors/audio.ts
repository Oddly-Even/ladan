/**
 * Audio extractor: speech-to-text via the registered **default transcription
 * model**. Slots into the same `FileExtractor` contract as the PDF/DOCX/text
 * extractors so the rest of the ingest pipeline (chunk → embed → search) is
 * unchanged — a transcript is just text with timestamps.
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
import { transcriptionModelForCredential } from "@/lib/providers/ai-sdk-factory";
import { loadProviderCredential } from "@/lib/providers/credentials";
import { resolveTranscriptionModel } from "@/lib/providers/transcription-models";
import { recordLlmUsage } from "@/lib/usage/recorder";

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
      return transcribe({ model, audio: audioBytes });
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

  // Probe the container for technical metadata (duration/codec/bitrate/…),
  // independent of the transcription provider. Best-effort: a parse failure
  // (odd/corrupt file) must not fail ingest — we just store null.
  let audioMetadata: AudioMetadata | null = null;
  try {
    const probed = await parseBuffer(bytes, { mimeType });
    audioMetadata = {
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
    audioMetadata = null;
  }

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
