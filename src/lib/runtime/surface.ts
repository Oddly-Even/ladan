/**
 * The shared runtime tool surface — one resolver that materializes tools from a
 * grant's collection ceiling, with no `mcp_server` row behind it.
 *
 * Two consumers, one build:
 *   - `/mcp/runtime/{channelRef}` — a published service channel's derived MCP
 *     endpoint. The channel's grant IS the ceiling.
 *   - the eval assistant arm, which had this surface first (as
 *     `grant-tool-surface.ts`) and kept the constants below for its virtual,
 *     row-less identity.
 *
 * Tools are built from the same `TemplateToolDef` shapes templates emit, then
 * run through the shared `buildToolDefinitions` pipeline, so this surface
 * can't drift from the template surface on wire shape or titles. Everything
 * downstream of `resolveTools` (capability filter, read-only filter,
 * instrumentation, steering prompt) applies unchanged.
 *
 * Access vs configuration: the collection ceiling arrives on
 * `opts.collectionCeiling` (threaded from `access.keyCeiling` by
 * `createMcpServerInstance`), so the defs are built directly from the grant's
 * scope with no post-hoc clamp. The MODELS are configuration and never come
 * from the grant — a runtime channel takes the deployment defaults
 * (`resolveDeploymentRuntimeModels`). Either model may be null; the tools that
 * need it are simply not emitted.
 *
 * Source: docs/runtime-endpoint.md.
 */
import { loadDefaultEmbeddingModel } from "@/lib/providers/embedding-models";
import { listCollections, listCollectionsByIds } from "@/lib/providers/collections";
import { resolveInstanceSettings } from "@/lib/instance-settings/resolve";
import { defaultInstanceLocale } from "@/lib/instance-settings/defaults";
import { fileToolDefs, type FileToolConsumer } from "@/mcp-templates/shared/file-tools";
import type { CreateMcpServerOptions } from "@/lib/mcp/server";
import {
  buildCorpusScopeSuffix,
  buildServerScopeSuffix,
  buildToolDefinitions,
  stampToolDefTagCeiling,
  type CollectionScopeInfo,
} from "@/lib/mcp/templates/materialize";
import type { TemplateToolDef } from "@/lib/mcp/templates/types";
import type { RuntimeToolModels } from "./policy";

/** System resource-tag keys carving the feed / e-service corpora out of the grant's collections. */
const FEEDS_TAG_KEY = "feeds";
const ESERVICES_TAG_KEY = "open_eplatform";

/**
 * Stable slug for the row-less runtime surface (`ToolContext.mcpServerSlug`).
 * Shows up in tool scope copy and telemetry. Runtime channels use their own
 * service slug instead.
 */
export const GRANT_CHAT_SLUG = "grant-chat";

/**
 * Sentinel `ToolContext.mcpServerId` for the row-less surface. A valid
 * UUID so usage-event attribution (`usage_event.mcp_server_id`, a soft FK-less
 * ref) inserts cleanly, but matching no `mcp_server` row — file lookups keyed
 * on it find nothing, which is correct: nothing can be ingested onto a surface
 * that exposes only read-only tools.
 *
 * A runtime channel does NOT use this: it passes its own `service_channel.id`,
 * which makes file-storage keys and `uploaded_file.mcp_server_id` real, so the
 * file workbench works on that surface.
 */
export const GRANT_CHAT_SERVER_ID = "00000000-0000-0000-0000-000000000000";

/**
 * Build the `TemplateToolDef[]` for a runtime surface over an explicit
 * collection set. Collection-bearing tools are emitted only when their corpus
 * is non-empty. Synthesis tools (deep_retrieve / overview / deep_research /
 * file qa + summarize) are emitted only when a completion model resolves; audio
 * intake + its read tools only when a transcription model does (surface pin,
 * else the deployment default). Uploaded files are embedded with the
 * deployment-default embedding model (the file workbench is skipped when none
 * is registered).
 *
 * Corpus-free kinds are emitted regardless of the collection set, so a
 * collection-less service (dataportal, file workbench, audio) still serves its
 * declared activity: `ask_user` and `grounding` always (capability-exempt),
 * the dataportal trio always (dropped downstream for channels without the
 * `dataportal` capability).
 */
async function runtimeToolDefs(
  collectionIds: string[] | null,
  models: RuntimeToolModels,
): Promise<{ defs: TemplateToolDef[]; collectionScope: CollectionScopeInfo[] }> {
  const allCollections =
    collectionIds === null ? await listCollections() : await listCollectionsByIds(collectionIds);
  const allIds = allCollections.map((c) => c.id);
  const [feedCollections, eserviceCollections, fileEmbedding] = await Promise.all([
    listCollectionsByIds(allIds, { tagKey: FEEDS_TAG_KEY }),
    listCollectionsByIds(allIds, { tagKey: ESERVICES_TAG_KEY }),
    loadDefaultEmbeddingModel(),
  ]);

  const feedIds = feedCollections.map((c) => c.id);
  const eserviceIds = eserviceCollections.map((c) => c.id);
  const completionModelId = models.completionModelId;
  // The resolved policy is the ONLY source: a service that disables
  // transcription resolves to null here, and a deployment-default fallback
  // would quietly bring the audio tools back.
  const transcriptionModelId = models.transcriptionModelId;

  // Retrieval policy that rides on the tool defs rather than on a model id.
  // Each is spread conditionally so an unset axis leaves the def's wire shape
  // exactly as it was before this policy existed.
  const rerank = models.rerankModelId ? { rerankModelId: models.rerankModelId } : {};
  const floor = models.authorityFloor ? { authorityFloor: models.authorityFloor } : {};
  const noMix = models.noMix ? { noMix: true } : {};
  const resultUi = models.resultUi ? { resultUi: true } : {};
  // The policy stores a percentage (an operator-facing unit); the tool configs
  // take a 0..1 fraction. 100% is the tool default, so it stays unset.
  const sampling =
    models.groundednessSamplePercent === 100
      ? {}
      : { groundednessSampleRate: models.groundednessSamplePercent / 100 };

  const defs: TemplateToolDef[] = [];

  // Always-on disambiguation primitive (content-free, read-only,
  // REST-excluded; degrades to card/text where elicitation isn't available).
  // Outside the corpus gate: a collection-less service (dataportal, file
  // workbench, audio) still gets to ask.
  defs.push({ kind: "ask_user" });

  // Model-supplied chart rendering — content-free like ask_user, but only
  // meaningful on an MCP Apps host, so it rides the resultUi policy instead
  // of being always-on (on a text-only host it would just echo the model's
  // own numbers back as a table).
  if (models.resultUi) defs.push({ kind: "create_chart" });

  if (allIds.length > 0) {
    defs.push({
      kind: "search_knowledge",
      collections: allIds,
      ...rerank,
      ...floor,
      ...noMix,
      ...resultUi,
    });
    defs.push({ kind: "browse_documents", collections: allIds });
    defs.push({ kind: "get_document", collections: allIds });
    defs.push({ kind: "get_lineage", collections: allIds, ...resultUi });
    defs.push({ kind: "ingest_collection_file", collections: allIds });
    defs.push({ kind: "expand_context", collections: allIds });
    defs.push({ kind: "list_recent_changes", collections: allIds });
    defs.push({ kind: "describe_scope", collections: allIds, ...resultUi });
    // Collection-scoped tabular tools (DuckDB over csv/xlsx files in the
    // grant's collections) — gated by the `tabular` capability downstream.
    defs.push({ kind: "list_datasets", collections: allIds });
    defs.push({ kind: "inspect_dataset", collections: allIds, ...resultUi });
    defs.push({ kind: "query_dataset", collections: allIds, ...resultUi });
    defs.push({ kind: "assert_dataset", collections: allIds, ...resultUi });
    // The synthesis ladder needs a completion model. With none registered the
    // surface stays retrieval-only rather than advertising tools that would
    // fail at call time. Groundedness scoring rides on the deployment's
    // helper-default model when one is registered.
    if (completionModelId) {
      const grounded = models.groundednessModelId
        ? { groundednessModelId: models.groundednessModelId, ...sampling }
        : {};
      defs.push({ kind: "deep_retrieve", collections: allIds, completionModelId, ...rerank });
      defs.push({
        kind: "overview",
        collections: allIds,
        completionModelId,
        ...rerank,
        ...grounded,
        ...resultUi,
      });
      // `deep_research` has no rerank stage — it never had one, even in the
      // template generation.
      defs.push({
        kind: "deep_research",
        collections: allIds,
        completionModelId,
        ...grounded,
        ...resultUi,
      });
    }
    // The ladder spans four price points — give the model the price tag.
    defs.push({ kind: "estimate_cost" });
  }

  // File workbench: intake + list + delete + tabular always; qa/summarize need
  // a completion model, the audio tools a transcription model. Uploaded files
  // are embedded with the deployment default model and qa blends them with the
  // grant's collection set.
  if (fileEmbedding) {
    const consumers: FileToolConsumer[] = ["ingest", "list", "delete", "tabular"];
    if (completionModelId) consumers.push("qa", "summarize");
    if (transcriptionModelId)
      consumers.push("transcribe", "getTranscript", "transcriptionStatus", "audioMetadata");
    defs.push(
      ...fileToolDefs({
        consumers,
        embeddingModelId: fileEmbedding.id,
        ...resultUi,
        ...(completionModelId ? { completionModelId } : {}),
        ...(transcriptionModelId ? { transcriptionModelId } : {}),
        ...(models.groundednessModelId
          ? { groundednessModelId: models.groundednessModelId, ...sampling }
          : {}),
        pinnedCollectionIds: allIds,
      }),
    );
  }

  if (feedIds.length > 0) defs.push({ kind: "search_feeds", collections: feedIds });
  if (eserviceIds.length > 0) defs.push({ kind: "search_eservices", collections: eserviceIds });

  // Live dataportal.se lookups — external registry, no corpus prerequisite.
  // Emitted for every surface; the capability filter drops them from channels
  // whose service does not declare `dataportal`. No publisher pin on the
  // runtime surface (that was per-endpoint template config; a per-service pin
  // is a later service-policy field).
  defs.push({ kind: "search_dataportal", ...resultUi });
  defs.push({ kind: "get_dataportal_dataset" });
  defs.push({ kind: "find_dataportal_organisations" });

  // Date/org grounding — content-free, capability-exempt, built from the
  // instance settings (the runtime surface has no template parameters).
  const settings = await resolveInstanceSettings(defaultInstanceLocale());
  defs.push({
    kind: "grounding",
    organizationName: settings.instanceName,
    language: settings.defaultLocale === "sv" ? "sv-SE" : "en-US",
    timezone: settings.timezone,
    descriptionOverride: { enabled: false, helperGeneration: false },
  });

  return {
    defs,
    collectionScope: allCollections.map((c) => ({
      name: c.name,
      audienceDescription: c.audienceDescription ?? null,
    })),
  };
}

/**
 * The `resolveTools` implementation for a runtime surface. Pass the models the
 * gated tools should run on; the collection ceiling arrives per-request from
 * the authenticated grant.
 */
export function runtimeToolResolver(
  models: RuntimeToolModels,
): NonNullable<CreateMcpServerOptions["resolveTools"]> {
  return async (ctx, toolDeps, opts) => {
    const { defs: rawDefs, collectionScope } = await runtimeToolDefs(
      opts.collectionCeiling ?? null,
      models,
    );
    // The grant's content-tag slice (avgränsning) — stamped the same way the
    // template path does it, so both surfaces enforce the knowledge axis
    // identically. Tag-capable retrieval tools get it as their `tags` ceiling.
    const tagCeiling = opts.tagCeiling ?? null;
    const defs = rawDefs
      .map((d) => stampToolDefTagCeiling(d, tagCeiling))
      .filter((d): d is TemplateToolDef => d !== null);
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
