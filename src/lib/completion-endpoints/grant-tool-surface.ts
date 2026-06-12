/**
 * Virtual, grant-scoped tool surface for the public completion-endpoint chat.
 *
 * The chat surface has no `mcp_server` row behind it: the grant IS the scope.
 * `grantChatToolResolver` plugs into `createMcpServerInstance` via
 * `resolveTools` and builds the full retrieval tool surface over the grant's
 * explicit collection set (the collection ceiling, or every collection when
 * the ceiling is unrestricted) — so one connection serves the whole grant,
 * regardless of how many endpoints or embedding models its collections span
 * (search groups collections by model at query time).
 *
 * Tools are built from the same `TemplateToolDef` shapes templates emit, then
 * run through the shared `buildToolDefinitions` pipeline, so this surface
 * can't drift from the template surface on wire shape or titles. Everything
 * downstream of `resolveTools` (capability filter, read-only filter,
 * instrumentation, steering prompt) applies unchanged.
 *
 * Per-grant model overrides (the api_key's `completion_model_id` /
 * `transcription_model_id` columns) are consumed HERE: configuration, not
 * access — they pick WHICH registered model the gated tools run on, taking
 * precedence over the deployment defaults. An override also surfaces the
 * gated tools on a deployment with NO default registered (the
 * audio-only-grant case).
 */
import { loadDefaultCompletionModel } from "@/lib/providers/completion-models";
import { loadDefaultTranscriptionModel } from "@/lib/providers/transcription-models";
import { loadDefaultEmbeddingModel } from "@/lib/providers/embedding-models";
import { listCollections, listCollectionsByIds } from "@/lib/providers/collections";
import { fileToolDefs, type FileToolConsumer } from "@/mcp-templates/shared/file-tools";
import type { ApiKeyModelOverrides } from "@/lib/auth/api-keys";
import type { CreateMcpServerOptions } from "@/lib/mcp/server";
import { buildServerScopeSuffix, buildToolDefinitions } from "@/lib/mcp/templates/materialize";
import type { TemplateToolDef } from "@/lib/mcp/templates/types";

/** System resource-tag keys carving the feed / e-service corpora out of the grant's collections. */
const FEEDS_TAG_KEY = "feeds";
const ESERVICES_TAG_KEY = "open_eplatform";

/**
 * Stable slug for the virtual surface (`ToolContext.mcpServerSlug`). Shows up
 * in tool scope copy and telemetry.
 */
export const GRANT_CHAT_SLUG = "grant-chat";

/**
 * Sentinel `ToolContext.mcpServerId` for the virtual surface. A valid UUID so
 * usage-event attribution (`usage_event.mcp_server_id`, a soft FK-less ref)
 * inserts cleanly, but matching no `mcp_server` row — file lookups keyed on it
 * find nothing, which is correct: nothing can be ingested onto a surface that
 * exposes only read-only tools.
 */
export const GRANT_CHAT_SERVER_ID = "00000000-0000-0000-0000-000000000000";

/**
 * Build the `TemplateToolDef[]` for a grant's chat surface over an explicit
 * collection set. Collection-bearing tools are emitted only when their corpus
 * is non-empty. Model-dependent tools (deep_retrieve / overview / qa /
 * summarize) are emitted only when a completion model resolves (grant
 * override, else the deployment default); audio intake + its read tools only
 * when a transcription model resolves the same way. Uploaded files are
 * embedded with the deployment-default embedding model (the file workbench is
 * skipped when none is registered).
 */
async function grantToolDefs(
  collectionIds: string[] | null,
  overrides?: ApiKeyModelOverrides | null,
): Promise<{ defs: TemplateToolDef[]; collectionNames: string[] }> {
  const allCollections =
    collectionIds === null ? await listCollections() : await listCollectionsByIds(collectionIds);
  const allIds = allCollections.map((c) => c.id);
  const [feedCollections, eserviceCollections, completion, transcription, fileEmbedding] =
    await Promise.all([
      listCollectionsByIds(allIds, { tagKey: FEEDS_TAG_KEY }),
      listCollectionsByIds(allIds, { tagKey: ESERVICES_TAG_KEY }),
      loadDefaultCompletionModel(),
      loadDefaultTranscriptionModel(),
      loadDefaultEmbeddingModel(),
    ]);

  const feedIds = feedCollections.map((c) => c.id);
  const eserviceIds = eserviceCollections.map((c) => c.id);
  const completionModelId = overrides?.completionModelId ?? completion?.id;
  const transcriptionModelId = overrides?.transcriptionModelId ?? transcription?.id;

  const defs: TemplateToolDef[] = [];

  if (allIds.length > 0) {
    defs.push({ kind: "search_knowledge", collections: allIds });
    defs.push({ kind: "browse_documents", collections: allIds });
    defs.push({ kind: "get_document", collections: allIds });
    defs.push({ kind: "get_lineage", collections: allIds });
    defs.push({ kind: "ingest_collection_file", collections: allIds });
    defs.push({ kind: "expand_context", collections: allIds });
    defs.push({ kind: "list_recent_changes", collections: allIds });
    // Collection-scoped tabular tools (DuckDB over csv/xlsx files in the
    // grant's collections) — gated by the `tabular` capability downstream.
    defs.push({ kind: "list_datasets", collections: allIds });
    defs.push({ kind: "inspect_dataset", collections: allIds });
    defs.push({ kind: "query_dataset", collections: allIds });
    defs.push({ kind: "assert_dataset", collections: allIds });
    if (completionModelId) {
      defs.push({ kind: "deep_retrieve", collections: allIds, completionModelId });
      defs.push({ kind: "overview", collections: allIds, completionModelId });
      defs.push({ kind: "deep_research", collections: allIds, completionModelId });
      // The ladder spans four price points — give the model the price tag.
      defs.push({ kind: "estimate_cost" });
    }
  }

  // File workbench: intake + list + delete + tabular; qa/summarize need a
  // completion model; the audio tools need a transcription model. Uploaded
  // files are embedded with the deployment default model and qa blends them
  // with the grant's collection set.
  if (fileEmbedding) {
    const consumers: FileToolConsumer[] = ["ingest", "list", "delete"];
    if (completionModelId) consumers.push("qa", "summarize");
    consumers.push("tabular");
    if (transcriptionModelId)
      consumers.push("transcribe", "getTranscript", "transcriptionStatus", "audioMetadata");
    defs.push(
      ...fileToolDefs({
        consumers,
        embeddingModelId: fileEmbedding.id,
        completionModelId,
        ...(transcriptionModelId ? { transcriptionModelId } : {}),
        pinnedCollectionIds: allIds,
      }),
    );
  }

  if (feedIds.length > 0) defs.push({ kind: "search_feeds", collections: feedIds });
  if (eserviceIds.length > 0) defs.push({ kind: "search_eservices", collections: eserviceIds });

  return { defs, collectionNames: allCollections.map((c) => c.name) };
}

/**
 * The `resolveTools` implementation for the grant chat surface. The grant's
 * collection ceiling arrives as `opts.collectionCeiling` (threaded from
 * `access.keyCeiling` by `createMcpServerInstance`), so the defs are built
 * directly from the ceiling — no post-hoc clamp needed.
 */
export function grantChatToolResolver(
  overrides?: ApiKeyModelOverrides | null,
): NonNullable<CreateMcpServerOptions["resolveTools"]> {
  return async (ctx, toolDeps, opts) => {
    const { defs, collectionNames } = await grantToolDefs(
      opts.collectionCeiling ?? null,
      overrides,
    );
    const scopeSuffix = buildServerScopeSuffix(ctx.mcpServerSlug, collectionNames);
    return buildToolDefinitions(defs, ctx, toolDeps, {
      scopeSuffix,
      overrideFor: () => undefined,
    });
  };
}
