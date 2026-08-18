/**
 * `ingest_urls` tool. Batch ingestion: the LLM passes one
 * or more URLs (signed URLs from the host, or self-URLs we previously
 * minted via REST upload), and the tool fans out — fetching + indexing
 * each URL in parallel, blocking until every file reaches `status='ready'`
 * (per-URL bounded by `waitTimeoutMs`).
 *
 * Each URL resolves via one of two paths:
 *   1. Staging self-URL short-circuit: URL points at our own staging tier
 *      (`/api/uploads/{id}`); we read the bytes server-side and copy them
 *      into this server's MCP scope. The staged row is left in place
 *      (non-destructive — re-ingestable until its TTL purge), so the SAME
 *      staging URL is the portable cross-server file handle: hand it to any
 *      number of servers' `ingest_urls` and each ingests under its own model.
 *   2. External URL: fetch via `fetchFileFromUrl` (SSRF-guarded), persist,
 *      enqueue ingest.
 *
 * Both paths converge through `waitForFileReady` so a follow-up
 * qa/summarize call in the same LLM turn is guaranteed to find the files
 * indexed. Per-URL failures (fetch error, timeout, ingest failure) are
 * surfaced individually in the result array — one bad URL doesn't fail
 * the whole batch. `isError: true` is set only when EVERY URL failed.
 *
 * Each successfully ingested file is also echoed as a typed MCP
 * `resource_link` content block (alongside the JSON), so a host can route
 * the same file into another server's `ingest_urls` without a human
 * copy-pasting URLs — see `docs/file-workbench.md`.
 *
 * Bytes never travel over MCP JSON — only URLs do. SSRF guarding is
 * enforced upstream in `fetchFileFromUrl`.
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { ToolDefinition } from "@/lib/mcp/types";
import type { ToolContext } from "@/lib/mcp/templates/types";
import {
  performMcpUploadFromStaging,
  performMcpUploadFromUrl,
  McpUploadError,
} from "@/lib/files/mcp-upload";
import {
  FileIngestFailedError,
  FileIngestTimeoutError,
  loadUploadedFileName,
  waitForFileReady as defaultWaitForFileReady,
  type UploadedFileRow,
} from "@/lib/files/uploaded-files";
import { FileWorkbenchAuthError } from "./authorize";
import { resolveWorkspaceForCall, WorkspaceIdInputSchema } from "./workspace";
import { buildFileRef, parseFileRef } from "./file-ref";
import { TOOL_KIND_METADATA } from "../tool-metadata";
import { findConnectionSecretForUrl } from "@/lib/openwebui/connection";

export const INGEST_URL_KIND = "ingest_url" as const;

const DEFAULT_DESCRIPTION =
  "Ingest documents and data files — PDF, DOCX, Markdown, plain text, CSV, XLSX — into the current workspace from URLs, including the signed URLs the host provides for attached files. Use this whenever the user attaches or links a file to work with. Returns a workspace_id plus a file_id per URL (the composite '{name}#{uuid}') to pass verbatim to the follow-up tools: qa/summarize for documents; for tabular files (CSV, XLSX) ingest first, then analyze with inspect_table/query_table. Multiple URLs ingest in parallel; bytes never travel over MCP — only URLs do.";

const MAX_URLS_PER_CALL = 20;
const DEFAULT_FANOUT_CONCURRENCY = 4;
/**
 * Audio transcription is far slower than text/table extraction, so give audio
 * files a longer synchronous wait before the caller has to fall back to
 * polling list_files. Non-audio keeps `waitForFileReady`'s default.
 */
const AUDIO_WAIT_TIMEOUT_MS = 120_000;

export const IngestUrlsInputSchema = z.object({
  urls: z
    .array(z.url())
    .min(1)
    .max(MAX_URLS_PER_CALL)
    .describe(
      `URLs to ingest (signed host URLs for attached files, or self-URLs). Up to ${MAX_URLS_PER_CALL} per call. Self-URLs short-circuit. Order is preserved in the response.`,
    ),
  workspace_id: WorkspaceIdInputSchema,
});

/**
 * Test-injection seam. Production omits this — the real `waitForFileReady`
 * polls `uploaded_file.status` until the BullMQ worker flips it to `ready`.
 * Tests inject a stub that drives `processFileIngest` synchronously, since
 * the worker isn't running in the test process.
 */
export type IngestUrlDeps = {
  waitForFileReady?: typeof defaultWaitForFileReady;
  /** Override the default 30s per-file timeout. Used by the timeout-behavior test. */
  waitTimeoutMs?: number;
  /** Override the default parallel-fetch concurrency. */
  concurrency?: number;
};

export type BuildFileWorkbenchIngestUrlArgs = {
  toolName: string;
  title?: string;
  description?: string;
  /** Server-scope suffix appended to the description (disambiguates co-located servers). */
  scopeSuffix?: string;
  ctx: ToolContext;
  deps?: IngestUrlDeps;
  /** When true, store uploaded files as host-scoped (no workspace binding). */
  skipSessionCheck?: boolean;
  /**
   * The request-effective transcription model this tool was materialized with
   * (per-grant override on the grant chat surface, pinned param on template
   * servers). Threaded into the upload so the audio gate + the
   * `uploaded_file` stamp use the same model the advertised tool carries —
   * `persistMcpUpload`'s own grant-less intake lookup is just the fallback.
   */
  transcriptionModelId?: string;
};

type FileResultOk = {
  url: string;
  file_id: string;
  status: string;
  name: string;
  mime_type: string;
  size_bytes: number;
  expires_at: string | null;
};

type FileResultErr = {
  url: string;
  error: string;
  file_id?: string;
  status?: string;
};

type FileResult = FileResultOk | FileResultErr;

/**
 * Match URLs of the form `{publicBaseUrl}/api/uploads/{id}` minted by our
 * own staging endpoint (`POST /api/uploads`). The staging tier is a
 * generic, MCP-scope-less byte store — `ingest_urls` is what brings the
 * bytes into a specific workspace. Returns the staged file's id; the
 * caller dispatches to `performMcpUploadFromStaging`.
 *
 * Anyone holding the per-MCP-server bearer + a valid staging id can
 * ingest. The staging id is an unguessable UUID, so the bearer is the real
 * gate (single-tenant trust model).
 */
function resolveStagedUrlId(rawUrl: string, ctx: ToolContext): string | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  const baseUrl = new URL(ctx.publicBaseUrl);
  if (url.host !== baseUrl.host) return null;
  const match = url.pathname.match(/^\/api\/uploads\/([0-9a-f-]{36})\/?$/i);
  return match ? match[1]!.toLowerCase() : null;
}

async function ingestOne(
  rawUrl: string,
  ctx: ToolContext,
  workspaceId: string | undefined,
  waitForFileReady: typeof defaultWaitForFileReady,
  waitTimeoutMs: number | undefined,
  transcriptionModelId: string | undefined,
): Promise<FileResult> {
  try {
    let fileId: string;
    let mimeType: string;
    const stagedId = resolveStagedUrlId(rawUrl, ctx);
    if (stagedId) {
      // Staging self-URL: read bytes server-side, copy into MCP scope,
      // one-shot-delete the staged row. `performMcpUploadFromStaging`
      // returns the composite '{name}#{uuid}' — unwrap to the bare UUID
      // for the wait/lookup.
      // Identity comes from the tool context: `mcpServerId` is the scoping id
      // (an mcp_server row, or the service_channel id on a runtime channel).
      const uploaded = await performMcpUploadFromStaging(
        { id: ctx.mcpServerId, slug: ctx.mcpServerSlug },
        workspaceId,
        stagedId,
        { ...(transcriptionModelId ? { transcriptionModelId } : {}) },
      );
      fileId = parseFileRef(uploaded.file_id).uuid;
      mimeType = uploaded.mime_type;
    } else {
      // External URL: fetch via SSRF-guarded HTTP, then persist + ingest. If
      // the URL's host matches a configured OpenWebUI connection, attach that
      // connection's bearer so an `/api/v1/files/{id}/content` pull is
      // authenticated — the credential is resolved + decrypted server-side and
      // never crosses the model. Non-OWUI URLs resolve to null (unauthenticated).
      const owui = await findConnectionSecretForUrl(rawUrl);
      const uploaded = await performMcpUploadFromUrl(
        { id: ctx.mcpServerId, slug: ctx.mcpServerSlug },
        workspaceId,
        rawUrl,
        {
          ...(owui ? { headers: { authorization: `Bearer ${owui.token}` } } : {}),
          ...(transcriptionModelId ? { transcriptionModelId } : {}),
        },
      );
      fileId = parseFileRef(uploaded.file_id).uuid;
      mimeType = uploaded.mime_type;
    }

    // An injected timeout (tests) wins; otherwise audio gets the longer wait.
    const effectiveTimeoutMs =
      waitTimeoutMs ?? (mimeType.startsWith("audio/") ? AUDIO_WAIT_TIMEOUT_MS : undefined);
    const ready: UploadedFileRow = await waitForFileReady(fileId, {
      ...(effectiveTimeoutMs !== undefined ? { timeoutMs: effectiveTimeoutMs } : {}),
    });

    return {
      url: rawUrl,
      file_id: buildFileRef(ready.id, ready.name),
      status: ready.status,
      name: ready.name,
      mime_type: ready.mimeType,
      size_bytes: ready.sizeBytes,
      expires_at: ready.expiresAt ? ready.expiresAt.toISOString() : null,
    };
  } catch (err) {
    if (err instanceof McpUploadError) {
      return { url: rawUrl, error: err.message, status: "failed" };
    }
    if (err instanceof FileIngestTimeoutError) {
      // Look up the name so the surfaced file_id matches the composite shape.
      // If the row vanished, fall back to bare UUID — we still want to return
      // something the user can poll on.
      const name = await loadUploadedFileName(err.fileId);
      return {
        url: rawUrl,
        error: `file is still ${err.lastStatus} after ${err.waitedMs}ms — call ingest_urls again with the same URL to keep waiting, or poll list_files until status='ready'.`,
        file_id: name ? buildFileRef(err.fileId, name) : err.fileId,
        status: err.lastStatus,
      };
    }
    if (err instanceof FileIngestFailedError) {
      const name = await loadUploadedFileName(err.fileId);
      return {
        url: rawUrl,
        error: err.message,
        file_id: name ? buildFileRef(err.fileId, name) : err.fileId,
        status: "failed",
      };
    }
    throw err;
  }
}

/**
 * Worker-pool runner: dispatch `inputs` across at most `concurrency`
 * concurrent workers, preserving input order in the result array.
 */
async function runWithConcurrency<T, R>(
  inputs: T[],
  concurrency: number,
  task: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(inputs.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, inputs.length) }, async () => {
    for (;;) {
      const i = cursor++;
      if (i >= inputs.length) return;
      results[i] = await task(inputs[i]!, i);
    }
  });
  await Promise.all(workers);
  return results;
}

export function buildFileWorkbenchIngestUrlTool(
  args: BuildFileWorkbenchIngestUrlArgs,
): ToolDefinition {
  const meta = TOOL_KIND_METADATA[INGEST_URL_KIND]!;
  const title = args.title ?? meta.defaultTitle;
  const description = (args.description ?? DEFAULT_DESCRIPTION) + (args.scopeSuffix ?? "");
  const annotations = meta.defaultAnnotations;
  const inputSchema = IngestUrlsInputSchema.shape;
  const waitForFileReady = args.deps?.waitForFileReady ?? defaultWaitForFileReady;
  const waitTimeoutMs = args.deps?.waitTimeoutMs;
  const concurrency = args.deps?.concurrency ?? DEFAULT_FANOUT_CONCURRENCY;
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
            // The one state-creating tool: mints the workspace when nothing
            // resolves, so the handle exists before any file lands.
            const workspaceId = await resolveWorkspaceForCall({
              requested: input.workspace_id,
              extra,
              ctx: args.ctx,
              skipSessionCheck: args.skipSessionCheck,
              create: true,
            });
            const results = await runWithConcurrency(input.urls, concurrency, (rawUrl) =>
              ingestOne(
                rawUrl,
                args.ctx,
                workspaceId,
                waitForFileReady,
                waitTimeoutMs,
                args.transcriptionModelId,
              ),
            );
            const allFailed = results.every((r) => "error" in r);
            // Primary machine-readable result block (downstream tools + tests
            // parse content[0]); keep it first.
            const content: CallToolResult["content"] = [
              {
                type: "text",
                text: JSON.stringify({
                  files: results,
                  ...(workspaceId ? { workspace_id: workspaceId } : {}),
                }),
              },
            ];
            // Append a by-the-book `resource_link` per successfully ingested
            // file. Its `uri` is the file's reusable source URL — a host can
            // hand the same URL to another server's `ingest_urls` to reuse the
            // file without re-uploading. `audience` includes "assistant" (not
            // just "user" like image links) because this handle is meant to be
            // routed by the host, not merely displayed.
            for (const r of results) {
              if ("error" in r) continue;
              content.push({
                type: "resource_link",
                uri: r.url,
                name: r.name,
                ...(r.mime_type ? { mimeType: r.mime_type } : {}),
                annotations: { audience: ["user", "assistant"] },
              });
            }
            return {
              content,
              ...(allFailed ? { isError: true as const } : {}),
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
