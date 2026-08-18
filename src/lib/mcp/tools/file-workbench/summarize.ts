/**
 * `file_workbench_summarize` tool. Wraps the summarize LangGraph
 * (map-reduce) with MCP-specific concerns: input validation, session-scope
 * authorization on the single file id, and a JSON response.
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolDefinition } from "@/lib/mcp/types";
import type { ToolContext } from "@/lib/mcp/templates/types";
import {
  runSummarize,
  type SummarizeGraphDeps,
  type SummarizeStyle,
} from "@/lib/llm/graphs/summarize";
import { imageRefsToResourceLinks } from "@/lib/mcp/image-links";
import { assertWorkspaceOwnsFiles, FileWorkbenchAuthError } from "../session-files/authorize";
import { resolveWorkspaceForCall, WorkspaceIdInputSchema } from "../session-files/workspace";
import { assertNoTabularFiles } from "./tabular-authorize";
import { assertNoUntranscribedAudio } from "../audio/audio-authorize";
import { FileRefSchema, parseFileRef } from "../session-files/file-ref";
import { TOOL_KIND_METADATA } from "../tool-metadata";

export const FILE_WORKBENCH_SUMMARIZE_KIND = "file_workbench_summarize" as const;

export const SummarizeConfigSchema = z.object({
  completionModelId: z.uuid(),
});
export type SummarizeConfig = z.infer<typeof SummarizeConfigSchema>;

const DEFAULT_DESCRIPTION =
  "Summarize a single uploaded file via map-reduce. Pass the composite file_id from ingest_urls / list_files. Choose a style: executive | bullets | section_by_section. Figures from the document are attached as image links.";

const STYLES: readonly SummarizeStyle[] = ["executive", "bullets", "section_by_section"];

export const SummarizeInputSchema = z.object({
  file_id: FileRefSchema.describe(
    "file_id from ingest_urls / list_files. Composite '{name}#{uuid}' — pass it verbatim.",
  ),
  style: z
    .enum(STYLES)
    .default("executive")
    .describe("Output shape — executive (default), bullets, or section_by_section."),
  workspace_id: WorkspaceIdInputSchema,
});

export type BuildFileWorkbenchSummarizeArgs = {
  toolName: string;
  config: SummarizeConfig;
  title?: string;
  description?: string;
  /** Server-scope suffix appended to the description (disambiguates co-located servers). */
  scopeSuffix?: string;
  ctx: ToolContext;
  graphDeps?: SummarizeGraphDeps;
  /** When true, summarize host-scoped files (no session required). */
  skipSessionCheck?: boolean;
};

export function buildFileWorkbenchSummarizeTool(
  args: BuildFileWorkbenchSummarizeArgs,
): ToolDefinition {
  const meta = TOOL_KIND_METADATA[FILE_WORKBENCH_SUMMARIZE_KIND]!;
  const title = args.title ?? meta.defaultTitle;
  const description = (args.description ?? DEFAULT_DESCRIPTION) + (args.scopeSuffix ?? "");
  const annotations = meta.defaultAnnotations;
  const inputSchema = SummarizeInputSchema.shape;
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
            const workspaceId = await resolveWorkspaceForCall({
              requested: input.workspace_id,
              extra,
              ctx: args.ctx,
              skipSessionCheck: args.skipSessionCheck,
            });
            const ref = parseFileRef(input.file_id);
            await assertWorkspaceOwnsFiles(
              [ref],
              args.ctx.mcpServerId,
              workspaceId,
              args.ctx.mcpServerSlug,
            );
            await assertNoTabularFiles([ref], args.ctx.mcpServerId, workspaceId);
            await assertNoUntranscribedAudio([ref], args.ctx.mcpServerId, workspaceId);
            const result = await runSummarize(
              {
                fileId: ref.uuid,
                completionModelId: args.config.completionModelId,
                style: input.style,
                attribution: {
                  mcpServerId: args.ctx.mcpServerId,
                  mcpSessionId: typeof extra?.sessionId === "string" ? extra.sessionId : null,
                  toolName: args.toolName,
                  uploadedFileId: ref.uuid,
                  apiKeyId: args.ctx.apiKeyId,
                },
              },
              args.graphDeps,
            );
            // Standard MCP shape: the summary prose is a `text` block; the
            // document's figures follow as typed `resource_link` image blocks
            // (audience-gated, deduped by URL) — the reliable channel for hosts
            // to render images. `structuredContent` mirrors both for
            // programmatic consumers.
            return {
              content: [
                { type: "text", text: result.summary },
                ...imageRefsToResourceLinks(result.images),
              ],
              structuredContent: {
                summary: result.summary,
                chunkCount: result.chunkCount,
                images: result.images,
                name: ref.name,
                ...(workspaceId ? { workspace_id: workspaceId } : {}),
              },
            };
          } catch (err) {
            if (err instanceof FileWorkbenchAuthError) {
              return {
                content: [{ type: "text", text: err.message }],
                isError: true,
              };
            }
            throw err;
          }
        },
      );
    },
  };
}
