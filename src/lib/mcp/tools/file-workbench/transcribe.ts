/**
 * `file_workbench_transcribe` tool. Returns the transcript of an uploaded
 * audio file — the text (with inline `[mm:ss]` markers) plus `structuredContent`
 * carrying precise per-segment timestamps, detected language, and duration.
 *
 * Transcription itself happens at ingest time (the audio extractor calls the
 * default transcription model when the file is uploaded), so this tool is a
 * read: it loads the already-computed transcript from `uploaded_file`. If the
 * file is still processing it returns a poll instruction; if ingest failed it
 * surfaces the error.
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
import { formatTimestamp } from "@/lib/files/extractors/audio";
import { assertSessionId, FileWorkbenchAuthError } from "./authorize";
import { buildFileRef, FileRefSchema, parseFileRef } from "./file-ref";
import { TOOL_KIND_METADATA } from "../tool-metadata";
import { MCP_APP_MIME_TYPE } from "@/lib/mcp/apps/bundle";
import {
  TRANSCRIPT_VIEWER_APP_NAME,
  TRANSCRIPT_VIEWER_RESOURCE_URI,
  transcriptViewerAppHtml,
} from "./transcribe-meta";

export const FILE_WORKBENCH_TRANSCRIBE_KIND = "file_workbench_transcribe" as const;

const DEFAULT_DESCRIPTION =
  "Return the transcript of an uploaded audio file (mp3, m4a, wav, …) with timestamps. Pass the composite file_id from ingest/list_files, or omit it to transcribe the most recent audio file in this session. The response carries the full transcript text with inline [mm:ss] markers plus structured per-segment timings, the detected language, and the duration.";

export const TranscribeInputSchema = z.object({
  file_id: FileRefSchema.optional().describe(
    "file_id from ingest / list_files (composite '{name}#{uuid}'). Omit to use the latest audio file uploaded in this session.",
  ),
});

export type BuildFileWorkbenchTranscribeArgs = {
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

export function buildFileWorkbenchTranscribeTool(
  args: BuildFileWorkbenchTranscribeArgs,
): ToolDefinition {
  const meta = TOOL_KIND_METADATA[FILE_WORKBENCH_TRANSCRIBE_KIND]!;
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

            if (file.status === "failed") {
              return {
                content: [
                  { type: "text", text: `transcription failed: ${file.error ?? "unknown error"}` },
                ],
                isError: true,
              };
            }

            if (file.status !== "ready") {
              return {
                content: [
                  {
                    type: "text",
                    text: `audio "${file.name}" is still ${file.status} — transcription is in progress. Poll list_files until status is "ready", then call transcribe again.`,
                  },
                ],
              };
            }

            const text = transcriptText(file);
            const structuredContent = {
              // Always the canonical composite '{slug}#{uuid}' so follow-up
              // calls (qa/summarize/delete) can echo it back through
              // FileRefSchema — a bare UUID from the latest-file path would
              // fail that contract.
              file_id: buildFileRef(file.id, file.name),
              name: file.name,
              language: file.transcriptLanguage,
              duration_seconds: file.durationSeconds,
              segments: (file.transcriptSegments ?? []).map((s) => ({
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
