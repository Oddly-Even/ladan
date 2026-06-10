/**
 * `file_workbench_audio_metadata` tool. Returns technical + tag metadata for an
 * uploaded audio file — duration, container, codec, bitrate, sample rate,
 * channels, plus file name/size/status and any embedded tags. The technical
 * fields are probed from the file at ingest (music-metadata) and stored on
 * `uploaded_file.audio_metadata`; this tool is a pure read.
 *
 * `file_id` is optional — omitted, it targets the most recent audio file in the
 * session (the common "I just dropped an mp3" case).
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolDefinition } from "@/lib/mcp/types";
import type { ToolContext } from "@/lib/mcp/templates/types";
import {
  loadLatestMcpAudioFileForSession,
  loadMcpAudioFileForSession,
  type McpTranscriptFile,
} from "@/lib/files/uploaded-files";
import { resolveTranscriptionModel } from "@/lib/providers/transcription-models";
import { estimateTranscriptionCost, type TranscriptionCostEstimate } from "@/lib/usage/pricing";
import { TranscriptionCostEstimateSchema } from "./transcribe";
import { assertSessionId, FileWorkbenchAuthError } from "./authorize";
import { buildFileRef, FileRefSchema, parseFileRef } from "./file-ref";
import { TOOL_KIND_METADATA } from "../tool-metadata";

export const FILE_WORKBENCH_AUDIO_METADATA_KIND = "file_workbench_audio_metadata" as const;

export const AudioMetadataInputSchema = z.object({
  file_id: FileRefSchema.optional().describe(
    "file_id from ingest / list_files (composite '{name}#{uuid}'). Omit to use the latest audio file uploaded in this session.",
  ),
});

// Mirrors `metadataPayload` below field-for-field; the `audio` object mirrors
// `AudioMetadata` in src/lib/files/extract.ts.
export const AudioMetadataOutputSchema = z.object({
  file_id: z
    .string()
    .describe("Composite '{name}#{uuid}' — echo into transcribe/qa/summarize calls."),
  name: z.string(),
  mime_type: z.string(),
  size_bytes: z.number().int(),
  status: z.string().describe('Always "ready" — non-ready files return an error result.'),
  created_at: z.string(),
  expires_at: z.string().nullable(),
  duration_seconds: z.number().nullable(),
  language: z.string().nullable(),
  transcribed: z
    .boolean()
    .describe("False until the transcribe tool has been called and finished."),
  segment_count: z.number().int(),
  estimated_transcription_cost: TranscriptionCostEstimateSchema.describe(
    "Deterministic dry-run for the transcribe tool: probed duration × the model's per-minute rate, with `basis` explaining any missing amount. Check it before calling transcribe.",
  ),
  audio: z
    .object({
      container: z.string().nullable(),
      codec: z.string().nullable(),
      durationSeconds: z.number().nullable(),
      bitrate: z.number().nullable(),
      sampleRate: z.number().nullable(),
      numberOfChannels: z.number().nullable(),
      lossless: z.boolean().nullable(),
      tags: z.record(z.string(), z.union([z.string(), z.number()])).nullable(),
    })
    .nullable()
    .describe("Probed container metadata — null when probing failed."),
});

export type BuildFileWorkbenchAudioMetadataArgs = {
  toolName: string;
  title?: string;
  description?: string;
  ctx: ToolContext;
  /** When true, operate on host-scoped files (no session required). */
  skipSessionCheck?: boolean;
};

function metadataPayload(
  file: McpTranscriptFile,
  estimatedTranscriptionCost: TranscriptionCostEstimate,
) {
  return {
    file_id: buildFileRef(file.id, file.name),
    name: file.name,
    mime_type: file.mimeType,
    size_bytes: file.sizeBytes,
    status: file.status,
    created_at: file.createdAt.toISOString(),
    expires_at: file.expiresAt ? file.expiresAt.toISOString() : null,
    duration_seconds: file.durationSeconds,
    language: file.transcriptLanguage,
    transcribed: file.transcriptSegments != null,
    segment_count: file.transcriptSegments?.length ?? 0,
    // Free dry-run for the transcribe tool — `basis` explains a missing amount
    // (already_transcribed / unknown_duration / unpriced_model).
    estimated_transcription_cost: estimatedTranscriptionCost,
    // Container/codec/bitrate/sampleRate/channels/lossless/tags — null when the
    // probe failed or the format carried none.
    audio: file.audioMetadata,
  };
}

export function buildFileWorkbenchAudioMetadataTool(
  args: BuildFileWorkbenchAudioMetadataArgs,
): ToolDefinition {
  const meta = TOOL_KIND_METADATA[FILE_WORKBENCH_AUDIO_METADATA_KIND]!;
  const title = args.title ?? meta.defaultTitle;
  const description = args.description ?? meta.defaultDescription;
  const annotations = meta.defaultAnnotations;
  const inputSchema = AudioMetadataInputSchema.shape;
  return {
    name: args.toolName,
    title,
    description,
    annotations,
    inputSchema,
    outputSchema: AudioMetadataOutputSchema,
    register(server: McpServer) {
      server.registerTool(
        args.toolName,
        {
          title,
          description,
          inputSchema,
          outputSchema: AudioMetadataOutputSchema.shape,
          annotations,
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
                      : "no audio file found in this session — upload an audio file first.",
                  },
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
                    text: `audio "${file.name}" is still ${file.status} — poll list_files until status is "ready", then retry.`,
                  },
                ],
                isError: true,
              };
            }

            const transcribed = file.transcriptSegments != null;
            const resolved =
              !transcribed && file.transcriptionModelId
                ? await resolveTranscriptionModel(file.transcriptionModelId).catch(() => null)
                : null;
            const estimatedCost = estimateTranscriptionCost(
              file.durationSeconds,
              resolved?.pricing ?? null,
              { transcribed },
            );
            const payload = metadataPayload(file, estimatedCost);
            return {
              content: [{ type: "text", text: JSON.stringify(payload) }],
              structuredContent: payload,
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
