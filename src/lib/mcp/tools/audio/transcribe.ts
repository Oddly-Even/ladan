/**
 * `audio_transcribe` tool — start-only. Ingest only stores audio bytes +
 * probes metadata; THIS tool is where the billed (per-minute) transcription
 * begins, so on manual-approval hosts the metered provider call is exactly
 * the call the user approves. It never returns the transcript — that is
 * `audio_get_transcript`'s job — so a fetch never renders as a second
 * "Transcribe audio" step in chat.
 *
 *   - Untranscribed ready file → claims it, enqueues the `transcribe-audio`
 *     job, and returns `status: "started"` with the deterministic cost quote
 *     (probed duration × the model's per-minute rate) and instructions to
 *     deliver the result via `get_transcript` (optionally waiting).
 *   - Transcribed file → short non-error `status: "already_transcribed"`
 *     notice pointing at `get_transcript`; nothing is re-billed.
 *   - Still processing (ingest or a running transcription) → pointer to
 *     `get_transcript` (wait) / `transcription_status`.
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
  loadLatestMcpAudioFileForWorkspace,
  loadMcpAudioFileForWorkspace,
} from "@/lib/files/uploaded-files";
import { enqueueAudioTranscription } from "@/lib/queue/file-ingest-queue";
import { createTask } from "@/lib/tasks/store";
import { AUDIO_TRANSCRIPTION_TASK_KIND } from "@/lib/tasks/transcription";
import { resolveTranscriptionModel } from "@/lib/providers/transcription-models";
import { assertCostCapAllows, CostCapExceededError } from "@/lib/usage/cost-caps";
import { estimateTranscriptionCost } from "@/lib/usage/pricing";
import { formatTimestamp } from "@/lib/files/extractors/audio";
import { FileWorkbenchAuthError } from "../session-files/authorize";
import { resolveWorkspaceForCall, WorkspaceIdInputSchema } from "../session-files/workspace";
import { buildFileRef, FileRefSchema, parseFileRef } from "../session-files/file-ref";
import { TOOL_KIND_METADATA } from "../tool-metadata";
import { transcriptWaitBudgetMs } from "./wait-budget";

export const AUDIO_TRANSCRIBE_KIND = "audio_transcribe" as const;

export const TranscribeInputSchema = z.object({
  file_id: FileRefSchema.optional().describe(
    "file_id from ingest / list_files (composite '{name}#{uuid}'). Omit to use the latest audio file uploaded in this workspace.",
  ),
  workspace_id: WorkspaceIdInputSchema,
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

export const TranscribeOutputSchema = z.object({
  file_id: z
    .string()
    .describe("Composite '{name}#{uuid}' — echo into get_transcript/qa/summarize calls."),
  name: z.string(),
  status: z
    .enum(["started", "already_transcribed"])
    .describe(
      '"started": the billed transcription job was just kicked off — deliver the result via get_transcript (wait=true to wait for it). "already_transcribed": nothing was started; call get_transcript for the transcript.',
    ),
  duration_seconds: z.number().nullable(),
  estimated_cost: TranscriptionCostEstimateSchema.describe(
    "Deterministic price tag for the transcription this call started (or its absence, explained by `basis`).",
  ),
});

export type BuildAudioTranscribeArgs = {
  toolName: string;
  title?: string;
  description?: string;
  ctx: ToolContext;
  /** When true, operate on host-scoped files (no session required). */
  skipSessionCheck?: boolean;
};

export function buildAudioTranscribeTool(args: BuildAudioTranscribeArgs): ToolDefinition {
  const meta = TOOL_KIND_METADATA[AUDIO_TRANSCRIBE_KIND]!;
  const title = args.title ?? meta.defaultTitle;
  const description = args.description ?? meta.defaultDescription;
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
      server.registerTool(
        args.toolName,
        {
          title,
          description,
          inputSchema,
          outputSchema: TranscribeOutputSchema.shape,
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
                      : "no audio file found in this workspace — upload an audio file first, then call transcribe.",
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
              if (claimed) {
                await enqueueAudioTranscription(file.id);
                // Durable task handle for the started job (internal read-model
                // today; the MCP tasks-extension handle once the 2026-07-28
                // core lands). Upsert: a retry refreshes the same task.
                await createTask({
                  kind: AUDIO_TRANSCRIPTION_TASK_KIND,
                  subjectRef: file.id,
                  mcpServerId: args.ctx.mcpServerId,
                  apiKeyId: args.ctx.apiKeyId ?? null,
                  workspaceId: workspaceId ?? null,
                });
              }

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
              const capSeconds = Math.round(transcriptWaitBudgetMs(file.durationSeconds) / 1000);
              return {
                content: [
                  {
                    type: "text",
                    text: `${retryPrefix}transcription started for "${file.name}" (${durationText}${costText}; billed per minute). It runs in the background. EITHER call get_transcript with wait=true now (it waits up to ~${capSeconds}s and returns the transcript) — do this when the user wants the result in this turn — OR end your turn and tell the user to ask again shortly. NEVER promise to report back on your own; you cannot send messages after the turn ends. Use transcription_status only when the user asks about progress.`,
                  },
                ],
                structuredContent: {
                  file_id: buildFileRef(file.id, file.name),
                  name: file.name,
                  status: "started",
                  duration_seconds: file.durationSeconds,
                  estimated_cost: estimatedCost,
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
                    text: `audio "${file.name}" is already being processed — a transcription (or the ingest) is running; this call did NOT start a new one. Call get_transcript with wait=true to wait for the result, or use transcription_status for a free progress check. Do not poll in a loop, and NEVER promise to report back on your own.`,
                  },
                ],
                isError: true,
              };
            }

            // Ready + segments present: nothing to start, nothing re-billed.
            return {
              content: [
                {
                  type: "text",
                  text: `"${file.name}" is already transcribed — call get_transcript for the transcript (reading it is free; this call did NOT start a new transcription).`,
                },
              ],
              structuredContent: {
                file_id: buildFileRef(file.id, file.name),
                name: file.name,
                status: "already_transcribed",
                duration_seconds: file.durationSeconds,
                estimated_cost: estimateTranscriptionCost(file.durationSeconds, null, {
                  transcribed: true,
                }),
              },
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
