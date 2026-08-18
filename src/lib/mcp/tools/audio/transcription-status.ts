/**
 * `audio_transcription_status` tool — the free poll companion to
 * `transcribe`. Pure read of the file's state, so a model checking progress
 * renders as "Transcription status" in chat instead of looking like a
 * re-transcription, and a `failed` job surfaces its error instead of an
 * eternal "still processing". Never starts (or re-starts) anything.
 *
 * `file_id` is optional — omitted, it targets the most recent audio file in the
 * session.
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolDefinition } from "@/lib/mcp/types";
import type { ToolContext } from "@/lib/mcp/templates/types";
import {
  loadLatestMcpAudioFileForWorkspace,
  loadMcpAudioFileForWorkspace,
  type McpTranscriptFile,
} from "@/lib/files/uploaded-files";
import { resolveTranscriptionModel } from "@/lib/providers/transcription-models";
import { estimateTranscriptionCost } from "@/lib/usage/pricing";
import { FileWorkbenchAuthError } from "../session-files/authorize";
import { resolveWorkspaceForCall, WorkspaceIdInputSchema } from "../session-files/workspace";
import { buildFileRef, FileRefSchema, parseFileRef } from "../session-files/file-ref";
import { TOOL_KIND_METADATA } from "../tool-metadata";
import { TranscriptionCostEstimateSchema } from "./transcribe";

export const AUDIO_TRANSCRIPTION_STATUS_KIND = "audio_transcription_status" as const;

export const TranscriptionStatusInputSchema = z.object({
  file_id: FileRefSchema.optional().describe(
    "file_id from ingest / list_files (composite '{name}#{uuid}'). Omit to use the latest audio file uploaded in this workspace.",
  ),
  workspace_id: WorkspaceIdInputSchema,
});

export const TranscriptionStatusOutputSchema = z.object({
  file_id: z.string().describe("Composite '{name}#{uuid}'."),
  name: z.string(),
  status: z
    .enum(["not_started", "transcribing", "ready", "failed"])
    .describe(
      '"not_started": uploaded but transcribe has not been called — the estimated cost says what it would cost. "transcribing": the job is running (or the file is still ingesting) — get_transcript with wait=true waits for it. "ready": call get_transcript for the transcript. "failed": see `error`.',
    ),
  error: z.string().nullable().describe("Failure reason when status is failed."),
  duration_seconds: z.number().nullable(),
  estimated_cost: TranscriptionCostEstimateSchema,
});

export type BuildAudioTranscriptionStatusArgs = {
  toolName: string;
  title?: string;
  description?: string;
  ctx: ToolContext;
  /** When true, operate on host-scoped files (no session required). */
  skipSessionCheck?: boolean;
};

function statusOf(file: McpTranscriptFile): "not_started" | "transcribing" | "ready" | "failed" {
  if (file.status === "failed") return "failed";
  if (file.status !== "ready") return "transcribing";
  return file.transcriptSegments == null ? "not_started" : "ready";
}

function statusText(file: McpTranscriptFile, status: ReturnType<typeof statusOf>): string {
  switch (status) {
    case "failed":
      return `transcription of "${file.name}" failed: ${file.error ?? "unknown error"}`;
    case "transcribing":
      return `"${file.name}" is still being transcribed — call get_transcript with wait=true to wait for the result, or tell the user it's underway and end your turn (do NOT poll in a loop, and never promise to report back on your own).`;
    case "not_started":
      return `"${file.name}" is uploaded but not transcribed — call transcribe to start (billed per minute).`;
    case "ready":
      return `"${file.name}" is transcribed — call get_transcript for the transcript.`;
  }
}

export function buildAudioTranscriptionStatusTool(
  args: BuildAudioTranscriptionStatusArgs,
): ToolDefinition {
  const meta = TOOL_KIND_METADATA[AUDIO_TRANSCRIPTION_STATUS_KIND]!;
  const title = args.title ?? meta.defaultTitle;
  const description = args.description ?? meta.defaultDescription;
  const annotations = meta.defaultAnnotations;
  const inputSchema = TranscriptionStatusInputSchema.shape;
  return {
    name: args.toolName,
    title,
    description,
    annotations,
    inputSchema,
    outputSchema: TranscriptionStatusOutputSchema,
    register(server: McpServer) {
      server.registerTool(
        args.toolName,
        {
          title,
          description,
          inputSchema,
          outputSchema: TranscriptionStatusOutputSchema.shape,
          annotations,
        },
        async (input, extra) => {
          try {
            const workspaceId = await resolveWorkspaceForCall({
              requested: input.workspace_id,
              extra,
              ctx: args.ctx,
              skipSessionCheck: args.skipSessionCheck,
            });
            const file = input.file_id
              ? await loadMcpAudioFileForWorkspace(
                  args.ctx.mcpServerId,
                  workspaceId,
                  parseFileRef(input.file_id).uuid,
                )
              : await loadLatestMcpAudioFileForWorkspace(args.ctx.mcpServerId, workspaceId);

            if (!file) {
              return {
                content: [
                  {
                    type: "text",
                    text: input.file_id
                      ? `audio file not found in this workspace: ${input.file_id}`
                      : "no audio file found in this workspace — upload an audio file first.",
                  },
                ],
                isError: true,
              };
            }

            const status = statusOf(file);
            const transcribed = file.transcriptSegments != null;
            const resolved =
              !transcribed && file.transcriptionModelId
                ? await resolveTranscriptionModel(file.transcriptionModelId).catch(() => null)
                : null;
            const payload = {
              file_id: buildFileRef(file.id, file.name),
              name: file.name,
              status,
              error: status === "failed" ? (file.error ?? "unknown error") : null,
              duration_seconds: file.durationSeconds,
              estimated_cost: estimateTranscriptionCost(
                file.durationSeconds,
                resolved?.pricing ?? null,
                { transcribed },
              ),
            };
            return {
              content: [{ type: "text", text: statusText(file, status) }],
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
