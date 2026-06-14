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
 * The models the gated tools run on are ENDPOINT configuration (the
 * `completion_endpoint` row's model columns) — the grant only scopes access.
 * The tool synthesis model is the endpoint's tool model, falling back to its
 * chat model; the transcription model is the endpoint's, falling back to the
 * deployment default. Pinning a transcription model on the endpoint also
 * surfaces the audio tools on a deployment with NO default registered.
 */
import { loadDefaultTranscriptionModel } from "@/lib/providers/transcription-models";
import { loadDefaultEmbeddingModel } from "@/lib/providers/embedding-models";
import { listCollections, listCollectionsByIds } from "@/lib/providers/collections";
import { UNSCOPED } from "@/lib/auth/domain-scope";
import { fileToolDefs, type FileToolConsumer } from "@/mcp-templates/shared/file-tools";
import type { CreateMcpServerOptions } from "@/lib/mcp/server";
import {
  buildCorpusScopeSuffix,
  buildServerScopeSuffix,
  buildToolDefinitions,
  type CollectionScopeInfo,
} from "@/lib/mcp/templates/materialize";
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
 * The endpoint's model configuration, as the tool surface consumes it. The
 * tool-model fallback to the endpoint's chat model has already been applied
 * by the caller (see `buildEndpointChatToolSurface`), so `completionModelId`
 * is always set; `transcriptionModelId` falls back to the deployment default
 * here (null ⇒ default, and no audio tools when no default exists either).
 */
export type EndpointToolModels = {
  completionModelId: string;
  transcriptionModelId: string | null;
};

/**
 * Build the `TemplateToolDef[]` for a grant's chat surface over an explicit
 * collection set. Collection-bearing tools are emitted only when their corpus
 * is non-empty. The synthesis tools (deep_retrieve / overview / qa /
 * summarize) run on the endpoint's tool model; audio intake + its read tools
 * are emitted only when a transcription model resolves (endpoint pin, else
 * the deployment default). Uploaded files are embedded with the
 * deployment-default embedding model (the file workbench is skipped when none
 * is registered).
 */
async function grantToolDefs(
  collectionIds: string[] | null,
  models: EndpointToolModels,
): Promise<{ defs: TemplateToolDef[]; collectionScope: CollectionScopeInfo[] }> {
  const allCollections =
    collectionIds === null
      ? await listCollections(UNSCOPED)
      : await listCollectionsByIds(collectionIds);
  const allIds = allCollections.map((c) => c.id);
  const [feedCollections, eserviceCollections, transcription, fileEmbedding] = await Promise.all([
    listCollectionsByIds(allIds, { tagKey: FEEDS_TAG_KEY }),
    listCollectionsByIds(allIds, { tagKey: ESERVICES_TAG_KEY }),
    loadDefaultTranscriptionModel(),
    loadDefaultEmbeddingModel(),
  ]);

  const feedIds = feedCollections.map((c) => c.id);
  const eserviceIds = eserviceCollections.map((c) => c.id);
  const completionModelId = models.completionModelId;
  const transcriptionModelId = models.transcriptionModelId ?? transcription?.id;

  const defs: TemplateToolDef[] = [];

  if (allIds.length > 0) {
    defs.push({ kind: "search_knowledge", collections: allIds });
    defs.push({ kind: "browse_documents", collections: allIds });
    defs.push({ kind: "get_document", collections: allIds });
    defs.push({ kind: "get_lineage", collections: allIds });
    defs.push({ kind: "ingest_collection_file", collections: allIds });
    defs.push({ kind: "expand_context", collections: allIds });
    defs.push({ kind: "list_recent_changes", collections: allIds });
    defs.push({ kind: "describe_scope", collections: allIds });
    // Always-on disambiguation primitive (content-free, read-only,
    // REST-excluded; degrades to card/text where elicitation isn't available).
    defs.push({ kind: "ask_user" });
    // Collection-scoped tabular tools (DuckDB over csv/xlsx files in the
    // grant's collections) — gated by the `tabular` capability downstream.
    defs.push({ kind: "list_datasets", collections: allIds });
    defs.push({ kind: "inspect_dataset", collections: allIds });
    defs.push({ kind: "query_dataset", collections: allIds });
    defs.push({ kind: "assert_dataset", collections: allIds });
    defs.push({ kind: "deep_retrieve", collections: allIds, completionModelId });
    defs.push({ kind: "overview", collections: allIds, completionModelId });
    defs.push({ kind: "deep_research", collections: allIds, completionModelId });
    // The ladder spans four price points — give the model the price tag.
    defs.push({ kind: "estimate_cost" });
  }

  // File workbench: intake + list + delete + qa/summarize + tabular; the
  // audio tools need a transcription model. Uploaded files are embedded with
  // the deployment default model and qa blends them with the grant's
  // collection set.
  if (fileEmbedding) {
    const consumers: FileToolConsumer[] = [
      "ingest",
      "list",
      "delete",
      "qa",
      "summarize",
      "tabular",
    ];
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

  return {
    defs,
    collectionScope: allCollections.map((c) => ({
      name: c.name,
      audienceDescription: c.audienceDescription ?? null,
    })),
  };
}

/**
 * The `resolveTools` implementation for the grant chat surface. The grant's
 * collection ceiling arrives as `opts.collectionCeiling` (threaded from
 * `access.keyCeiling` by `createMcpServerInstance`), so the defs are built
 * directly from the ceiling — no post-hoc clamp needed. The models come from
 * the endpoint row (configuration), never from the grant (access).
 */
export function grantChatToolResolver(
  models: EndpointToolModels,
): NonNullable<CreateMcpServerOptions["resolveTools"]> {
  return async (ctx, toolDeps, opts) => {
    const { defs, collectionScope } = await grantToolDefs(opts.collectionCeiling ?? null, models);
    return buildToolDefinitions(defs, ctx, toolDeps, {
      scopeSuffix: buildServerScopeSuffix(
        ctx.mcpServerSlug,
        collectionScope.map((c) => c.name),
      ),
      corpusSuffix: buildCorpusScopeSuffix(collectionScope),
      overrideFor: () => undefined,
    });
  };
}
