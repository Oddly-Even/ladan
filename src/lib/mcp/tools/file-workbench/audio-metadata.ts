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
import { assertSessionId, FileWorkbenchAuthError } from "./authorize";
import { buildFileRef, FileRefSchema, parseFileRef } from "./file-ref";
import { TOOL_KIND_METADATA } from "../tool-metadata";

export const FILE_WORKBENCH_AUDIO_METADATA_KIND = "file_workbench_audio_metadata" as const;

export const AudioMetadataInputSchema = z.object({
  file_id: FileRefSchema.optional().describe(
    "file_id from ingest / list_files (composite '{name}#{uuid}'). Omit to use the latest audio file uploaded in this session.",
  ),
});

export type BuildFileWorkbenchAudioMetadataArgs = {
  toolName: string;
  title?: string;
  description?: string;
  ctx: ToolContext;
  /** When true, operate on host-scoped files (no session required). */
  skipSessionCheck?: boolean;
};

function metadataPayload(file: McpTranscriptFile) {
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
    segment_count: file.transcriptSegments?.length ?? 0,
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
    register(server: McpServer) {
      server.registerTool(
        args.toolName,
        { title, description, inputSchema, annotations },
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
              return {
                content: [
                  {
                    type: "text",
                    text: `audio "${file.name}" is still ${file.status} — poll list_files until status is "ready", then retry.`,
                  },
                ],
              };
            }

            const payload = metadataPayload(file);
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
