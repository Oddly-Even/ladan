/**
 * `audio_transcribe` tool — start-or-read. Ingest only stores audio
 * bytes + probes metadata; THIS tool is where the billed (per-minute)
 * transcription begins, so on manual-approval hosts the metered provider call
 * is exactly the call the user approves.
 *
 *   - Untranscribed ready file → claims it, enqueues the `transcribe-audio`
 *     job, and returns `status: "started"` with the deterministic cost quote
 *     (probed duration × the model's per-minute rate) and a poll instruction.
 *   - Transcribed file → returns the transcript: text (inline `[mm:ss]`
 *     markers by default, or SubRip/WebVTT via `format`) plus
 *     `structuredContent` with precise per-segment timestamps, language, and
 *     duration, typed by `TranscribeOutputSchema`.
 *   - Still processing (ingest or a running transcription) → poll instruction.
 *
 * `file_id` is optional — omitted, it targets the most recent audio file in the
 * session (the common "I just dropped an mp3" case).
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolDefinition } from "@/lib/mcp/types";
import type { ToolContext } from "@/lib/mcp/templates/types";
import {
  claimAudioTranscription,
  loadLatestMcpAudioFileForSession,
  loadMcpAudioFileForSession,
  type McpTranscriptFile,
} from "@/lib/files/uploaded-files";
import { enqueueAudioTranscription } from "@/lib/queue/file-ingest-queue";
import { resolveTranscriptionModel } from "@/lib/providers/transcription-models";
import { assertCostCapAllows, CostCapExceededError } from "@/lib/usage/cost-caps";
import { estimateTranscriptionCost } from "@/lib/usage/pricing";
import { formatTimestamp } from "@/lib/files/extractors/audio";
import { segmentsToSrt, segmentsToVtt } from "@/lib/files/transcript-formats";
import { assertSessionId, FileWorkbenchAuthError } from "../session-files/authorize";
import { buildFileRef, FileRefSchema, parseFileRef } from "../session-files/file-ref";
import { TOOL_KIND_METADATA } from "../tool-metadata";
import { MCP_APP_MIME_TYPE } from "@/lib/mcp/apps/bundle";
import {
  TRANSCRIPT_VIEWER_APP_NAME,
  TRANSCRIPT_VIEWER_RESOURCE_URI,
  transcriptViewerAppHtml,
} from "./transcribe-meta";

export const AUDIO_TRANSCRIBE_KIND = "audio_transcribe" as const;

const DEFAULT_DESCRIPTION =
  'Transcribe an uploaded audio file (mp3, m4a, wav, …). Only call this to START a transcription (when the user asks for the transcript or about the audio\'s content — uploading alone is NOT a reason; it is billed per minute) or to FETCH the finished transcript. Never call it to check progress — that is transcription_status\'s job. Pass the composite file_id from ingest/list_files, or omit it for the most recent audio file in this session. The first call starts the transcription (the response includes the estimated cost); once transcription_status reports ready, call transcribe again for the transcript: text with inline [mm:ss] markers plus structured per-segment timings, the detected language, and the duration. Set format to "srt" or "vtt" to get the transcript as SubRip/WebVTT subtitles instead of inline [mm:ss] text.';

export const TranscribeInputSchema = z.object({
  file_id: FileRefSchema.optional().describe(
    "file_id from ingest / list_files (composite '{name}#{uuid}'). Omit to use the latest audio file uploaded in this session.",
  ),
  format: z
    .enum(["text", "srt", "vtt"])
    .optional()
    .describe(
      'Output format for the transcript text: "text" (default, inline [mm:ss] markers), "srt" (SubRip subtitles), or "vtt" (WebVTT subtitles). The structured result always carries the canonical per-segment timings regardless of format.',
    ),
});

/**
 * Shared by transcribe (start response) and audio_metadata (dry-run field).
 * `basis` makes the absence of a number self-explanatory.
 */
export const TranscriptionCostEstimateSchema = z.object({
  amount: z.number().nullable(),
  currency: z.string().nullable(),
  basis: z
    .enum(["quote", "already_transcribed", "unknown_duration", "unpriced_model"])
    .describe(
      '"quote": amount = probed duration × the model\'s per-minute rate. "already_transcribed": sunk cost, amount 0 — reading the transcript is free. "unknown_duration": the model is priced but the container probe could not determine length. "unpriced_model": no per-minute price is registered for the transcription model.',
    ),
});

const TranscriptSegmentSchema = z.object({
  start: z.number().describe("Segment start, seconds from the beginning of the audio."),
  end: z.number().describe("Segment end, seconds."),
  text: z.string(),
});

export const TranscribeOutputSchema = z.object({
  file_id: z
    .string()
    .describe("Composite '{name}#{uuid}' — echo into qa/summarize/delete_file calls."),
  name: z.string(),
  status: z
    .enum(["started", "ready"])
    .describe(
      '"started": transcription was just kicked off — poll list_files, then call transcribe again. "ready": the transcript below is complete.',
    ),
  language: z
    .string()
    .nullable()
    .describe("ISO-639-1 code the provider detected, null when unreported."),
  duration_seconds: z.number().nullable(),
  estimated_cost: TranscriptionCostEstimateSchema.describe(
    "Deterministic price tag for the transcription this call started (or its absence, explained by `basis`).",
  ),
  segments: z.array(TranscriptSegmentSchema).describe('Empty while status is "started".'),
});

export type BuildAudioTranscribeArgs = {
  toolName: string;
  title?: string;
  description?: string;
  ctx: ToolContext;
  /** When true, operate on host-scoped files (no session required). */
  skipSessionCheck?: boolean;
};

function transcriptText(file: McpTranscriptFile): string {
  const segments = file.transcriptSegments ?? [];
  // No time-coded segments (provider returned plain text) → fall back to the
  // stored transcript so transcribe still returns the words, just untimed.
  if (segments.length === 0) return file.extractedMarkdown?.trim() ?? "";
  return segments.map((s) => `[${formatTimestamp(s.start)}] ${s.text}`).join("\n");
}

export function buildAudioTranscribeTool(args: BuildAudioTranscribeArgs): ToolDefinition {
  const meta = TOOL_KIND_METADATA[AUDIO_TRANSCRIBE_KIND]!;
  const title = args.title ?? meta.defaultTitle;
  const description = args.description ?? DEFAULT_DESCRIPTION;
  const annotations = meta.defaultAnnotations;
  const inputSchema = TranscribeInputSchema.shape;
  return {
    name: args.toolName,
    title,
    description,
    annotations,
    inputSchema,
    outputSchema: TranscribeOutputSchema,
    register(server: McpServer) {
      // The transcript-viewer MCP App renders the structured result as a
      // scrollable, timestamped transcript. Registering the ui:// resource +
      // advertising it in `_meta` is inert for non-UI hosts (they ignore it
      // and still get the text + structuredContent).
      server.registerResource(
        TRANSCRIPT_VIEWER_APP_NAME,
        TRANSCRIPT_VIEWER_RESOURCE_URI,
        {
          title: "Transcript",
          description: "Interactive, timestamped transcript view for the transcribe tool.",
        },
        (uri) => ({
          contents: [
            { uri: uri.href, mimeType: MCP_APP_MIME_TYPE, text: transcriptViewerAppHtml() },
          ],
        }),
      );
      server.registerTool(
        args.toolName,
        {
          title,
          description,
          inputSchema,
          outputSchema: TranscribeOutputSchema.shape,
          annotations,
          _meta: {
            "openai/outputTemplate": TRANSCRIPT_VIEWER_RESOURCE_URI,
            "mcp/ui": { uri: TRANSCRIPT_VIEWER_RESOURCE_URI },
          },
        },
        async (input, extra) => {
          try {
            const sessionId = args.skipSessionCheck ? undefined : assertSessionId(extra?.sessionId);

            const file = input.file_id
              ? await loadMcpAudioFileForSession(
                  args.ctx.mcpServerId,
                  sessionId,
                  parseFileRef(input.file_id).uuid,
                )
              : await loadLatestMcpAudioFileForSession(args.ctx.mcpServerId, sessionId);

            if (!file) {
              return {
                content: [
                  {
                    type: "text",
                    text: input.file_id
                      ? `audio file not found in this session: ${input.file_id}`
                      : "no audio file found in this session — upload an audio file first, then call transcribe.",
                  },
                ],
                isError: true,
              };
            }

            // Untranscribed + ready (first start) or failed (explicit retry —
            // calling transcribe again IS the consent to bill again) → START
            // the billed job. The claim flips the status to processing
            // atomically, so racing calls start at most one job.
            if (
              file.transcriptSegments == null &&
              (file.status === "ready" || file.status === "failed")
            ) {
              if (!file.transcriptionModelId) {
                return {
                  content: [
                    {
                      type: "text",
                      text: "this server has no transcription model configured — set one under the server's parameters, then re-upload the audio file.",
                    },
                  ],
                  isError: true,
                };
              }
              // Cost-cap gate BEFORE the claim, so a capped budget never
              // flips the file into processing or enqueues the billed job.
              try {
                await assertCostCapAllows("transcription");
              } catch (err) {
                if (err instanceof CostCapExceededError) {
                  return { content: [{ type: "text", text: err.message }], isError: true };
                }
                throw err;
              }

              const previousError = file.status === "failed" ? (file.error ?? null) : null;
              const claimed = await claimAudioTranscription(file.id);
              if (claimed) await enqueueAudioTranscription(file.id);

              const resolved = await resolveTranscriptionModel(file.transcriptionModelId).catch(
                () => null,
              );
              const estimatedCost = estimateTranscriptionCost(
                file.durationSeconds,
                resolved?.pricing ?? null,
              );
              const durationText =
                file.durationSeconds != null
                  ? `${formatTimestamp(file.durationSeconds)} of audio`
                  : "unknown duration";
              const costText =
                estimatedCost.basis === "quote"
                  ? `, ≈${estimatedCost.amount!.toFixed(4)} ${estimatedCost.currency}`
                  : estimatedCost.basis === "unpriced_model"
                    ? ", no price registered for the transcription model"
                    : "";
              const retryPrefix = previousError
                ? `previous transcription attempt failed (${previousError}) — retrying. `
                : "";
              return {
                content: [
                  {
                    type: "text",
                    text: `${retryPrefix}transcription started for "${file.name}" (${durationText}${costText}; billed per minute). It runs in the background and can take a while. Do NOT poll in a loop — tell the user transcription is underway, end your turn, and check transcription_status on their next message; call transcribe again once it reports ready.`,
                  },
                ],
                structuredContent: {
                  file_id: buildFileRef(file.id, file.name),
                  name: file.name,
                  status: "started",
                  language: null,
                  duration_seconds: file.durationSeconds,
                  estimated_cost: estimatedCost,
                  segments: [],
                },
              };
            }

            if (file.status === "failed") {
              return {
                content: [
                  { type: "text", text: `transcription failed: ${file.error ?? "unknown error"}` },
                ],
                isError: true,
              };
            }

            if (file.status !== "ready") {
              // isError so the result is exempt from outputSchema validation —
              // the SDK rejects any non-error result lacking conforming
              // structuredContent once an output schema is declared.
              return {
                content: [
                  {
                    type: "text",
                    text: `audio "${file.name}" is still ${file.status} — transcription is in progress. Use transcription_status (NOT transcribe) for progress checks. Do not poll in a loop: tell the user it's underway, end your turn, and check transcription_status on their next message; call transcribe again only once it reports ready.`,
                  },
                ],
                isError: true,
              };
            }

            const format = input.format ?? "text";
            const segments = file.transcriptSegments ?? [];
            const text =
              format === "srt"
                ? segmentsToSrt(segments)
                : format === "vtt"
                  ? segmentsToVtt(segments)
                  : transcriptText(file);
            const structuredContent = {
              // Always the canonical composite '{slug}#{uuid}' so follow-up
              // calls (qa/summarize/delete) can echo it back through
              // FileRefSchema — a bare UUID from the latest-file path would
              // fail that contract.
              file_id: buildFileRef(file.id, file.name),
              name: file.name,
              status: "ready",
              language: file.transcriptLanguage,
              duration_seconds: file.durationSeconds,
              estimated_cost: estimateTranscriptionCost(file.durationSeconds, null, {
                transcribed: true,
              }),
              segments: segments.map((s) => ({
                start: s.start,
                end: s.end,
                text: s.text,
              })),
            };

            return {
              content: [{ type: "text", text: text || "(empty transcript)" }],
              structuredContent,
            };
          } catch (err) {
            if (err instanceof FileWorkbenchAuthError) {
              return { content: [{ type: "text", text: err.message }], isError: true };
            }
            throw err;
          }
        },
      );
    },
  };
}
