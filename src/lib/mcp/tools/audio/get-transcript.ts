/**
 * `audio_get_transcript` tool — the free read companion to `transcribe`.
 * Returns the finished transcript (inline `[mm:ss]` text by default, SubRip /
 * WebVTT via `format`) plus `structuredContent` with per-segment timestamps,
 * language, and duration. Never starts (or re-bills) a transcription — that
 * consent stays on `transcribe` — so fetching renders as "Get transcript" in
 * chat instead of looking like a re-transcription.
 *
 * `wait: true` turns the call into a bounded long-poll while a transcription
 * is running: the handler polls the row until the transcript lands, the job
 * fails, or a duration-derived budget runs out, emitting MCP progress
 * notifications along the way. The cap keeps the call well under common
 * client/request timeouts; on timeout the model gets a non-error
 * "still transcribing" result and hands the turn back to the user.
 *
 * `file_id` is optional — omitted, it targets the most recent audio file in
 * the session.
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { RequestHandlerExtra } from "@modelcontextprotocol/sdk/shared/protocol.js";
import type { ServerRequest, ServerNotification } from "@modelcontextprotocol/sdk/types.js";
import type { ToolDefinition } from "@/lib/mcp/types";
import type { ToolContext } from "@/lib/mcp/templates/types";
import {
  loadLatestMcpAudioFileForWorkspace,
  loadMcpAudioFileForWorkspace,
  waitForTranscript,
  type McpTranscriptFile,
  type TranscriptWaitResult,
} from "@/lib/files/uploaded-files";
import { estimateTranscriptionCost } from "@/lib/usage/pricing";
import { formatTimestamp } from "@/lib/files/extractors/audio";
import { segmentsToSrt, segmentsToVtt } from "@/lib/files/transcript-formats";
import { FileWorkbenchAuthError } from "../session-files/authorize";
import { resolveWorkspaceForCall, WorkspaceIdInputSchema } from "../session-files/workspace";
import { buildFileRef, FileRefSchema, parseFileRef } from "../session-files/file-ref";
import { TOOL_KIND_METADATA } from "../tool-metadata";
import { transcriptionPhase } from "@/lib/tasks/transcription";
import { MCP_APP_MIME_TYPE } from "@/lib/mcp/apps/bundle";
import {
  TRANSCRIPT_VIEWER_APP_NAME,
  TRANSCRIPT_VIEWER_RESOURCE_URI,
  transcriptViewerAppHtml,
} from "./transcribe-meta";
import { TranscriptionCostEstimateSchema } from "./transcribe";
import { transcriptWaitBudgetMs } from "./wait-budget";

export const AUDIO_GET_TRANSCRIPT_KIND = "audio_get_transcript" as const;

const PROGRESS_EVERY_MS = 5_000;

export const GetTranscriptInputSchema = z.object({
  file_id: FileRefSchema.optional().describe(
    "file_id from ingest / list_files (composite '{name}#{uuid}'). Omit to use the latest audio file uploaded in this workspace.",
  ),
  format: z
    .enum(["text", "srt", "vtt"])
    .optional()
    .describe(
      'Output format for the transcript text: "text" (default, inline [mm:ss] markers), "srt" (SubRip subtitles), or "vtt" (WebVTT subtitles). The structured result always carries the canonical per-segment timings regardless of format.',
    ),
  wait: z
    .boolean()
    .optional()
    .describe(
      "When a transcription is still running, wait for it within this call (bounded by the audio's length, at most ~2 minutes) instead of returning immediately. The call then returns the transcript, or a still-transcribing notice if time ran out.",
    ),
  workspace_id: WorkspaceIdInputSchema,
});

const TranscriptSegmentSchema = z.object({
  start: z.number().describe("Segment start, seconds from the beginning of the audio."),
  end: z.number().describe("Segment end, seconds."),
  text: z.string(),
});

export const GetTranscriptOutputSchema = z.object({
  file_id: z
    .string()
    .describe("Composite '{name}#{uuid}' — echo into qa/summarize/delete_file calls."),
  name: z.string(),
  status: z
    .enum(["ready", "transcribing"])
    .describe(
      '"ready": the transcript below is complete. "transcribing": the job is still running (the wait budget ran out, or wait was not set) — tell the user and end your turn.',
    ),
  language: z
    .string()
    .nullable()
    .describe("ISO-639-1 code the provider detected, null when unreported."),
  duration_seconds: z.number().nullable(),
  estimated_cost: TranscriptionCostEstimateSchema.describe(
    'Always basis "already_transcribed" (amount 0) when status is "ready" — reading the transcript is free.',
  ),
  segments: z.array(TranscriptSegmentSchema).describe('Empty while status is "transcribing".'),
});

export type BuildAudioGetTranscriptArgs = {
  toolName: string;
  title?: string;
  description?: string;
  ctx: ToolContext;
  /** When true, operate on host-scoped files (no session required). */
  skipSessionCheck?: boolean;
  /** Test-injection seam for the wait loop. */
  deps?: { waitForTranscript?: typeof waitForTranscript };
};

function transcriptText(file: McpTranscriptFile): string {
  const segments = file.transcriptSegments ?? [];
  // No time-coded segments (provider returned plain text) → fall back to the
  // stored transcript so get_transcript still returns the words, just untimed.
  if (segments.length === 0) return file.extractedMarkdown?.trim() ?? "";
  return segments.map((s) => `[${formatTimestamp(s.start)}] ${s.text}`).join("\n");
}

/**
 * Best-effort progress emitter from the request's `extra`. Returns `undefined`
 * when the client sent no `progressToken`. Notifications are fire-and-forget —
 * a transport error never affects the result. (Same shape as `overview`.)
 */
function progressEmitterFor(
  extra: RequestHandlerExtra<ServerRequest, ServerNotification>,
): ((message: string, progress: number, total: number) => void) | undefined {
  const progressToken = extra._meta?.progressToken;
  if (progressToken === undefined) return undefined;
  return (message, progress, total) => {
    void extra
      .sendNotification({
        method: "notifications/progress",
        params: { progressToken, progress, total, message },
      })
      .catch(() => {
        // best-effort: degrade silently if the client can't receive it
      });
  };
}

function readyResult(file: McpTranscriptFile, format: "text" | "srt" | "vtt") {
  const segments = file.transcriptSegments ?? [];
  const text =
    format === "srt"
      ? segmentsToSrt(segments)
      : format === "vtt"
        ? segmentsToVtt(segments)
        : transcriptText(file);
  return {
    content: [{ type: "text" as const, text: text || "(empty transcript)" }],
    structuredContent: {
      // Always the canonical composite '{slug}#{uuid}' so follow-up calls
      // (qa/summarize/delete) can echo it back through FileRefSchema — a bare
      // UUID from the latest-file path would fail that contract.
      file_id: buildFileRef(file.id, file.name),
      name: file.name,
      status: "ready",
      language: file.transcriptLanguage,
      duration_seconds: file.durationSeconds,
      estimated_cost: estimateTranscriptionCost(file.durationSeconds, null, {
        transcribed: true,
      }),
      segments: segments.map((s) => ({ start: s.start, end: s.end, text: s.text })),
    },
  };
}

function transcribingResult(file: McpTranscriptFile, waitedMs: number | null) {
  const waitedText = waitedMs != null ? ` after waiting ~${Math.round(waitedMs / 1000)}s` : "";
  return {
    content: [
      {
        type: "text" as const,
        text: `"${file.name}" is still being transcribed${waitedText}. Tell the user the transcription is still running and end your turn — they can ask again in a moment. NEVER promise to report back on your own. (get_transcript with wait=true waits for it; transcription_status is the free progress read.)`,
      },
    ],
    structuredContent: {
      file_id: buildFileRef(file.id, file.name),
      name: file.name,
      status: "transcribing",
      language: null,
      duration_seconds: file.durationSeconds,
      estimated_cost: estimateTranscriptionCost(file.durationSeconds, null),
      segments: [],
    },
  };
}

function notStartedError(file: McpTranscriptFile) {
  return {
    content: [
      {
        type: "text" as const,
        text: `"${file.name}" has not been transcribed — call transcribe to start (billed per minute); this tool never starts one.`,
      },
    ],
    isError: true as const,
  };
}

function failedError(file: McpTranscriptFile) {
  return {
    content: [
      {
        type: "text" as const,
        text: `transcription of "${file.name}" failed: ${file.error ?? "unknown error"} — call transcribe to retry (billed per minute).`,
      },
    ],
    isError: true as const,
  };
}

export function buildAudioGetTranscriptTool(args: BuildAudioGetTranscriptArgs): ToolDefinition {
  const meta = TOOL_KIND_METADATA[AUDIO_GET_TRANSCRIPT_KIND]!;
  const title = args.title ?? meta.defaultTitle;
  const description = args.description ?? meta.defaultDescription;
  const annotations = meta.defaultAnnotations;
  const inputSchema = GetTranscriptInputSchema.shape;
  const wait = args.deps?.waitForTranscript ?? waitForTranscript;
  return {
    name: args.toolName,
    title,
    description,
    annotations,
    inputSchema,
    outputSchema: GetTranscriptOutputSchema,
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
          description: "Interactive, timestamped transcript view for the get_transcript tool.",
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
          outputSchema: GetTranscriptOutputSchema.shape,
          annotations,
          // Spec-standard app advertisement (SEP-1865), same key as every
          // other Ladan app tool. No proprietary vendor keys (project
          // posture: MCP surfaces follow the spec without extensions).
          _meta: { ui: { resourceUri: TRANSCRIPT_VIEWER_RESOURCE_URI } },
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
                      : "no audio file found in this workspace — upload an audio file first, then call transcribe.",
                  },
                ],
                isError: true,
              };
            }

            const format = input.format ?? "text";

            // Branch on the canonical transcription state machine (shared
            // with audio_transcription_status and the task adapter).
            switch (transcriptionPhase(file)) {
              case "ready":
                return readyResult(file, format);
              case "failed":
                return failedError(file);
              case "not_started":
                return notStartedError(file);
              case "transcribing":
                break;
            }

            // queued/processing — a transcription (or the ingest) is running.
            if (!input.wait) return transcribingResult(file, null);

            const timeoutMs = transcriptWaitBudgetMs(file.durationSeconds);
            const emitProgress = progressEmitterFor(extra);
            let lastEmitMs = 0;
            const result: TranscriptWaitResult = await wait(file.id, {
              timeoutMs,
              onPoll: (elapsedMs) => {
                if (!emitProgress || elapsedMs - lastEmitMs < PROGRESS_EVERY_MS) return;
                lastEmitMs = elapsedMs;
                emitProgress(
                  `transcribing "${file.name}" — ${Math.round(elapsedMs / 1000)}s elapsed`,
                  elapsedMs,
                  timeoutMs,
                );
              },
            });

            switch (result.outcome) {
              case "ready":
                return readyResult(result.file, format);
              case "failed":
                return failedError(result.file);
              case "not_started":
                return notStartedError(result.file);
              case "timeout":
                return transcribingResult(result.file, timeoutMs);
              case "missing":
                return {
                  content: [
                    {
                      type: "text",
                      text: `audio file no longer exists: "${file.name}" — it may have expired or been deleted.`,
                    },
                  ],
                  isError: true,
                };
            }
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
