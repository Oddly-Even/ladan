/**
 * `ingest_documents` tool kind — **durable** ingestion of files (by URL) into a
 * knowledge Collection. The model passes one or more URLs (typically the signed
 * download URLs the host mints for attached files); Ladan
 * fetches the bytes server-side (SSRF-guarded) and attaches each as a
 * collection-scoped `uploaded_file`, which the file-ingest worker chunks +
 * embeds so it becomes searchable via `search_knowledge`.
 *
 * Contrast with the file-workbench `ingest_urls`: that lands files in an
 * **ephemeral, session-scoped** workbench for in-chat qa/summarize. This tool
 * adds files to the collection **permanently** — the durable knowledge base.
 * The two are separate capabilities (`ingest` vs `file_workbench`).
 *
 * Bytes never travel over MCP — only URLs do. The host (e.g. Eneo) already mints
 * signed download URLs for attached files; this tool consumes them directly.
 * `Source:` the upload pipeline `performUpload` (`src/lib/files/upload.ts`) and
 * the SSRF-guarded fetch `fetchFileFromUrl` (`src/lib/files/url-ingest.ts`).
 */
import { z } from "zod";
import { inArray } from "drizzle-orm";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult, ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { db } from "@/lib/db/client";
import { collection } from "@/lib/db/schema";
import { fetchFileFromUrl } from "@/lib/files/url-ingest";
import { performUpload, UploadError } from "@/lib/files/upload";
import { logger } from "@/lib/logger";
import type { ToolDefinition } from "@/lib/mcp/types";

export const INGEST_COLLECTION_FILE_KIND = "ingest_collection_file";

export const IngestDocumentsConfigSchema = z.object({
  /** The collection ceiling this tool may ingest into (resolved ids). */
  collectionIds: z.array(z.uuid()).min(1),
});
export type IngestDocumentsConfig = z.infer<typeof IngestDocumentsConfigSchema>;

const MAX_URLS_PER_CALL = 20;
const DEFAULT_FANOUT_CONCURRENCY = 4;

const DEFAULT_DESCRIPTION =
  "Add documents to the knowledge base PERMANENTLY by ingesting files from URLs, including the signed URLs the host provides for attached files — PDF, DOCX, Markdown, plain text, CSV, XLSX. Use this when the user wants to save attached/linked files into the knowledge collection so they become searchable later (not just for this chat). Each file is fetched server-side, stored, and indexed; it then shows up in search_knowledge. Returns a status per URL. Multiple URLs ingest in parallel; bytes never travel over the tool — only URLs do.";

export const IngestDocumentsInputSchema = z.object({
  urls: z
    .array(z.url())
    .min(1)
    .max(MAX_URLS_PER_CALL)
    .describe(
      `URLs of files to add to the knowledge base (signed host URLs for attached files work). Up to ${MAX_URLS_PER_CALL} per call. Order is preserved in the response.`,
    ),
  collection: z
    .string()
    .min(1)
    .max(80)
    .optional()
    .describe(
      "Target collection slug. Optional when this tool exposes exactly one collection (the common case); required to disambiguate when it spans several.",
    ),
});

/**
 * Test-injection seam. Production omits it — the real `fetchFileFromUrl` /
 * `performUpload` run. Tests inject a `fetchFile` returning fixed bytes so they
 * don't reach the network or the SSRF guard.
 */
export type IngestDocumentsDeps = {
  fetchFile?: typeof fetchFileFromUrl;
  upload?: typeof performUpload;
  concurrency?: number;
};

const WRITE_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
};

export type BuildIngestDocumentsArgs = {
  toolName: string;
  config: IngestDocumentsConfig;
  title?: string;
  description?: string;
  deps?: IngestDocumentsDeps;
};

type IngestOutcome =
  | { url: string; ok: true; fileId: string; name: string; status: string }
  | { url: string; ok: false; error: string };

export function buildIngestDocumentsTool(args: BuildIngestDocumentsArgs): ToolDefinition {
  const title = args.title ?? "Add documents to the knowledge base";
  const description = args.description ?? DEFAULT_DESCRIPTION;
  const inputSchema = IngestDocumentsInputSchema.shape;
  const fetchFile = args.deps?.fetchFile ?? fetchFileFromUrl;
  const upload = args.deps?.upload ?? performUpload;
  const concurrency = args.deps?.concurrency ?? DEFAULT_FANOUT_CONCURRENCY;

  return {
    name: args.toolName,
    title,
    description,
    annotations: WRITE_ANNOTATIONS,
    inputSchema,
    register(server: McpServer) {
      server.registerTool(
        args.toolName,
        { title, description, inputSchema, annotations: WRITE_ANNOTATIONS },
        async ({ urls, collection: collectionArg }): Promise<CallToolResult> => {
          const targetSlug = await resolveTargetSlug(args.config.collectionIds, collectionArg);

          // Bounded-concurrency fan-out preserving input order.
          const outcomes: IngestOutcome[] = new Array(urls.length);
          let cursor = 0;
          async function worker() {
            for (;;) {
              const i = cursor++;
              if (i >= urls.length) return;
              const url = urls[i]!;
              try {
                const fetched = await fetchFile(url, {});
                // Buffer → Uint8Array<ArrayBuffer> so it's a valid BlobPart.
                const file = new File([new Uint8Array(fetched.bytes)], fetched.filename, {
                  type: fetched.mimeType,
                });
                const result = await upload(targetSlug, file);
                outcomes[i] = {
                  url,
                  ok: true,
                  fileId: result.id,
                  name: result.name,
                  status: result.status,
                };
              } catch (err) {
                const message =
                  err instanceof UploadError || err instanceof Error ? err.message : String(err);
                logger.warn({ url, err: message }, "ingest_documents: per-url ingest failed");
                outcomes[i] = { url, ok: false, error: message };
              }
            }
          }
          await Promise.all(
            Array.from({ length: Math.min(concurrency, urls.length) }, () => worker()),
          );

          const ingested = outcomes.filter((o) => o.ok).length;
          const body = {
            collection: targetSlug,
            ingested,
            failed: urls.length - ingested,
            results: outcomes,
          };
          return {
            content: [{ type: "text", text: JSON.stringify(body) }],
            // Only a total failure is an error — partial success still reports.
            isError: ingested === 0,
          };
        },
      );
    },
  };
}

/**
 * Resolve which collection to ingest into. `collectionIds` is the tool's
 * (clamped) ceiling; `arg` is an optional operator-supplied slug. Returns the
 * single target slug or throws an actionable error.
 */
async function resolveTargetSlug(
  collectionIds: string[],
  arg: string | undefined,
): Promise<string> {
  const rows = await db
    .select({ id: collection.id, slug: collection.slug })
    .from(collection)
    .where(inArray(collection.id, collectionIds));
  if (rows.length === 0) throw new Error("no collection in scope for ingestion");

  if (arg) {
    const match = rows.find((r) => r.slug === arg);
    if (!match) {
      throw new Error(
        `collection "${arg}" is not in this tool's scope (${rows.map((r) => r.slug).join(", ")})`,
      );
    }
    return match.slug;
  }
  if (rows.length > 1) {
    throw new Error(
      `this tool spans multiple collections — pass \`collection\` (one of: ${rows
        .map((r) => r.slug)
        .join(", ")})`,
    );
  }
  return rows[0]!.slug;
}
