/**
 * Universal endpoint materializer — the branch in `toolsForMcpServer`
 * alongside the template-backed and freeform paths.
 *
 * A `kind='universal'` `mcp_server` row is keyed by `embeddingModelId` (+ its
 * `authMode`) and exposes the *full* Ladan tool surface over **all collections
 * of that embedding model**, resolved dynamically at request time. There is no
 * per-server collection pick or capability config: a universal endpoint is the
 * raw ceiling, and the per-consumer narrowing (capabilities + collections) is
 * the API key's job (applied here via `collectionCeiling`, and downstream via
 * the capability filter in `server.ts`).
 *
 * Because membership is "share the embedding model" rather than a join row, a
 * freshly-created collection is searchable instantly and a deleted one drops
 * out with no cleanup — the whole point of the Access-first redesign.
 *
 * Tools are built from the same `TemplateToolDef` shapes templates emit, then
 * run through the shared `clampToolDefCollections` + `buildToolDefinitions`
 * pipeline, so the universal surface can't drift from the template surface on
 * wire shape, titles, or REST projection.
 */
import { loadDefaultCompletionModel } from "@/lib/providers/completion-models";
import { loadDefaultTranscriptionModel } from "@/lib/providers/transcription-models";
import { listCollectionsByEmbeddingModel } from "@/lib/providers/collections";
import { fileToolDefs, type FileToolConsumer } from "@/mcp-templates/shared/file-tools";
import type { ToolDefinition } from "@/lib/mcp/types";
import type { ToolDeps } from "@/lib/mcp/server";
import {
  buildServerScopeSuffix,
  buildToolDefinitions,
  clampToolDefCollections,
  toMaterializedConfig,
  type MaterializedToolConfig,
} from "./materialize";
import type { TemplateToolDef, ToolContext } from "./types";

/** System resource-tag keys carving the feed / e-service corpora out of a model's collections. */
const FEEDS_TAG_KEY = "feeds";
const ESERVICES_TAG_KEY = "open_eplatform";

export type UniversalServerRow = {
  id: string;
  embeddingModelId: string;
};

/**
 * Per-grant model overrides (the api_key's `completion_model_id` /
 * `transcription_model_id` columns). Configuration, not access — they pick
 * WHICH registered model the gated tools run on, taking precedence over the
 * deployment defaults. An override also surfaces the gated tools on a
 * deployment with NO default registered (the audio-only-grant case).
 */
export type UniversalModelOverrides = {
  completionModelId?: string | null;
  transcriptionModelId?: string | null;
};

export type UniversalMaterializeOptions = {
  /** API key collection ceiling; intersected into every retrieval tool. Null ⇒ no clamp. */
  collectionCeiling?: string[] | null;
  /** Per-grant model overrides; null/absent ⇒ deployment defaults. */
  modelOverrides?: UniversalModelOverrides | null;
};

/**
 * Build the `TemplateToolDef[]` for a universal endpoint over its embedding
 * model's collections. Collection-bearing tools are emitted only when their
 * corpus is non-empty (an empty model exposes just the file workbench). Model-
 * dependent tools (deep_retrieve / overview / qa / summarize) are emitted only
 * when a completion model resolves (grant override, else the deployment
 * default); audio intake + its read tools only when a transcription model
 * resolves the same way.
 */
async function universalToolDefs(
  embeddingModelId: string,
  overrides?: UniversalModelOverrides | null,
): Promise<{ defs: TemplateToolDef[]; collectionNames: string[] }> {
  const [allCollections, feedCollections, eserviceCollections, completion, transcription] =
    await Promise.all([
      listCollectionsByEmbeddingModel(embeddingModelId),
      listCollectionsByEmbeddingModel(embeddingModelId, { tagKey: FEEDS_TAG_KEY }),
      listCollectionsByEmbeddingModel(embeddingModelId, { tagKey: ESERVICES_TAG_KEY }),
      loadDefaultCompletionModel(),
      loadDefaultTranscriptionModel(),
    ]);

  const allIds = allCollections.map((c) => c.id);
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
    if (completionModelId) {
      defs.push({ kind: "deep_retrieve", collections: allIds, completionModelId });
      defs.push({ kind: "overview", collections: allIds, completionModelId });
      defs.push({ kind: "deep_research", collections: allIds, completionModelId });
      // The ladder spans four price points — give the model the price tag.
      defs.push({ kind: "estimate_cost" });
    }
  }

  // File workbench: always intake + list + delete + tabular; qa/summarize need a
  // completion model; the audio tools (transcribe/get_transcript/status/metadata)
  // + audio intake need a transcription model. Uploaded files are embedded with
  // this endpoint's model and qa blends them with the model's whole collection set.
  const consumers: FileToolConsumer[] = ["ingest", "list", "delete"];
  if (completionModelId) consumers.push("qa", "summarize");
  consumers.push("tabular");
  if (transcriptionModelId)
    consumers.push("transcribe", "getTranscript", "transcriptionStatus", "audioMetadata");
  defs.push(
    ...fileToolDefs({
      consumers,
      embeddingModelId,
      completionModelId,
      ...(transcriptionModelId ? { transcriptionModelId } : {}),
      pinnedCollectionIds: allIds,
    }),
  );

  if (feedIds.length > 0) defs.push({ kind: "search_feeds", collections: feedIds });
  if (eserviceIds.length > 0) defs.push({ kind: "search_eservices", collections: eserviceIds });

  return { defs, collectionNames: allCollections.map((c) => c.name) };
}

/**
 * Materialize a universal endpoint's tools. Resolves the model's collection set
 * dynamically (per request — no cache yet; this is the documented caching
 * follow-up for Stage 2), clamps to the API key ceiling, then runs the shared
 * `buildToolDefinitions` translation. Universal rows carry no per-tool
 * description overrides, so `overrideFor` is a no-op.
 */
export async function materializeUniversalServerTools(
  server: UniversalServerRow,
  ctx: ToolContext,
  toolDeps: ToolDeps = {},
  opts: UniversalMaterializeOptions = {},
): Promise<ToolDefinition[]> {
  const ceiling = opts.collectionCeiling ?? null;
  const { defs, collectionNames } = await universalToolDefs(
    server.embeddingModelId,
    opts.modelOverrides,
  );
  const clamped = defs
    .map((td) => clampToolDefCollections(td, ceiling))
    .filter((td): td is TemplateToolDef => td !== null);
  const scopeSuffix = buildServerScopeSuffix(ctx.mcpServerSlug, collectionNames);
  return buildToolDefinitions(clamped, ctx, toolDeps, {
    scopeSuffix,
    overrideFor: () => undefined,
  });
}

/**
 * Sibling of `materializeServerToolConfigs` (the template path) for universal
 * endpoints: returns the (kind, name, config) tuples for the *same* tool defs
 * the universal MCP surface advertises. The upload pipeline reads its file-intake
 * config off this so a universal endpoint's "accepts uploads" answer can't drift
 * from the `ingest` tool it actually exposes (`resolveIntakeConfig`).
 */
export async function materializeUniversalServerToolConfigs(
  embeddingModelId: string,
  overrides?: UniversalModelOverrides | null,
): Promise<MaterializedToolConfig[]> {
  const { defs } = await universalToolDefs(embeddingModelId, overrides);
  return defs.map(toMaterializedConfig);
}
