/**
 * Gap-remediation assistant — the action half of the Insights loop, shared by
 * the web action (`src/app/actions/gap-remediation.ts`) and the management MCP
 * ops (`suggest_gap_remediation` / `apply_gap_remediation`).
 *
 * `suggestGapRemediationCommand` is read-only: it asks the deployment helper
 * model to turn one mined `gap_cluster` into concrete actions (install a catalog
 * source, tune a crawl, enable reranking, create a space) and then HYDRATES the
 * proposal against source-of-truth — every catalog id, crawl source id, rerank
 * model id, and target slug is re-resolved, and anything the model invented is
 * dropped. The model never names a real mutation target that isn't re-resolved.
 *
 * `applyGapRemediationCommand` composes the EXISTING commands
 * (`installCatalogSourceCommand`, `updateSourceCommand`,
 * `updateMcpServerParametersCommand`, `createCollectionCommand`), so each action
 * carries its own audit row + RBAC check — this command adds only the
 * orchestration plus a single `admin.gap_cluster.remediate` row that records the
 * action set (the seam the autonomous draft+approve fast-follow will reuse).
 */
import { withAudit } from "@/lib/audit/audited";
import type { AuthzContext } from "@/lib/auth/authz-context";
import {
  appendAppliedRemediations,
  getGapCluster,
  updateGapClusterStatus,
  type AppliedRemediation,
  type GapClusterRow,
} from "@/lib/analytics/gap-clusters";
import { loadDefaultHelperCompletionModel } from "@/lib/providers/completion-models";
import { runHelperObject } from "@/lib/ai-helpers/helper-completion";
import {
  listCollectionsWithStats,
  loadCollectionById,
  loadCollectionBySlug,
} from "@/lib/providers/collections";
import { listCrawlSourcesForCollection } from "@/lib/sources/crawl-sources";
import { listRerankModels, loadRerankModel } from "@/lib/providers/rerank-models";
import { listCatalogEntries, SOURCE_CATALOG } from "@/lib/source-catalog";
import { ensurePairedKnowledgeEndpoint } from "@/lib/mcp/provisioning";
import { slugify } from "@/lib/text/slug";
import {
  GapRemediationProposalSchema,
  type ApplyGapRemediation,
  type GapRemediationProposal,
  type RemediationAction,
  type SuggestGapRemediation,
} from "@/lib/schemas/gap-remediation";
import { InstallCatalogSourceSchema } from "@/lib/schemas/source-catalog";
import { createCollectionCommand } from "./collections";
import { installCatalogSourceCommand } from "./source-catalog";
import { updateSourceCommand } from "./sources";
import { updateMcpServerParametersCommand } from "./mcp-servers";
import { actorFields } from "./audit";

// ---------------------------------------------------------------------------
// Suggest
// ---------------------------------------------------------------------------

/**
 * One applyable action plus language-neutral display data. `action` is the
 * validated core the apply step re-parses; `label`/`targetSpace` are proper
 * nouns (source/space/model names) the UI and the MCP renderer compose labels
 * from — never pre-baked, localized strings.
 */
export type HydratedRemediationAction = {
  action: RemediationAction;
  label: string;
  targetSpace: string;
  reason: string;
  confidence: "high" | "medium" | "low";
};

export type SuggestGapRemediationResult =
  | { ok: false; reason: "no_helper_model" | "cluster_not_found" | "no_collection" }
  | {
      ok: true;
      clusterId: string;
      themeLabel: string;
      actions: HydratedRemediationAction[];
      generatedByModelId: string;
    };

const SYSTEM_PROMPT = [
  "You help a public-sector operator fix a knowledge gap in a Swedish RAG platform.",
  "A 'gap' is a cluster of related questions the knowledge base answered poorly. You are given the",
  "gap's theme, example questions, signal kinds, the affected knowledge space, its current crawl",
  "sources, the source catalog, the other spaces, and the available rerank models.",
  "Propose a small set of concrete actions (at most 5) that would close the gap.",
  "",
  "Action kinds:",
  "- install_catalog_source: install a catalog feed/crawl preset (by entryId) whose topic fits the",
  "  gap. Best for zero_hit gaps (the content is simply missing). Set targetSlug only to redirect the",
  "  install to a DIFFERENT existing space (by slug) when the theme clearly belongs there; omit it to",
  "  install into the gap's own space. Only use entryIds present in the catalog.",
  "- tune_crawl: adjust an existing crawl source (by sourceId, must be one listed for the gap's space).",
  "  Raise depth or widen crawlScope when content is too shallow; shorten refreshIntervalMinutes when",
  "  content is stale. Only use sourceIds listed for the gap's space.",
  "- tune_retrieval: enable a reranker (by rerankModelId from the provided list) for the gap space's",
  "  search. Best for low_score gaps where the content exists but ranks weakly. Only suggest this when",
  "  a rerank model is available.",
  "- create_space: propose a NEW knowledge space (name, URL-safe slug, audienceDescription, example",
  "  questions) only when the theme is a domain that NO existing space serves.",
  "",
  "Rules: give a one-sentence `reason` and a `confidence` (high/medium/low) per action. Prefer tuning",
  "or extending what already exists over creating new. Never invent ids or slugs not in the context.",
  "Return an empty actions array if nothing concrete applies (e.g. the gap is all errors).",
].join("\n");

export async function suggestGapRemediationCommand(
  authz: AuthzContext,
  input: SuggestGapRemediation,
): Promise<SuggestGapRemediationResult> {
  authz.require("read", "Insights");

  const helper = await loadDefaultHelperCompletionModel();
  if (!helper) return { ok: false, reason: "no_helper_model" };

  const cluster = await getGapCluster(input.clusterId);
  if (!cluster) return { ok: false, reason: "cluster_not_found" };
  if (!cluster.collectionId) return { ok: false, reason: "no_collection" };

  const [spaces, rerankModels] = await Promise.all([
    listCollectionsWithStats(authz.scope),
    listRerankModels(),
  ]);
  const gapCollection = spaces.find((s) => s.id === cluster.collectionId);
  if (!gapCollection) return { ok: false, reason: "no_collection" };

  const sources = await listCrawlSourcesForCollection(gapCollection.slug);
  // Only feed/crawl presets are one-click installable; datasets/e-services need
  // params the model can't supply, so they stay out of the remediation surface.
  const catalog = listCatalogEntries().filter((e) => e.kind === "feed" || e.kind === "crawl");

  const sourcesContext = sources.map((s) => ({
    sourceId: s.id,
    url: s.url,
    crawlType: s.crawlType,
    depth: s.depth,
    crawlScope: s.crawlScope,
    refreshIntervalMinutes: s.refreshIntervalMinutes,
    autoRefresh: s.autoRefresh,
  }));
  const catalogContext = catalog.map((e) => ({
    entryId: e.id,
    kind: e.kind,
    provider: e.provider,
    label: e.label,
    description: e.description,
    sectors: [...e.sectors],
  }));
  const otherSpaces = spaces
    .filter((s) => s.id !== cluster.collectionId)
    .map((s) => ({ slug: s.slug, name: s.name, description: s.audienceDescription }));
  const rerankContext = rerankModels.map((m) => ({ rerankModelId: m.id, modelName: m.modelName }));

  const { object, modelId } = await runHelperObject({
    helperModelId: helper.id,
    schema: GapRemediationProposalSchema,
    system: SYSTEM_PROMPT,
    prompt: [
      `Gap theme: ${cluster.themeLabel}`,
      `Signal kinds: ${cluster.signalKinds.join(", ") || "(none)"}`,
      `Failed questions (${cluster.queryCount} total):\n${cluster.exampleQueries.map((q) => `- ${q}`).join("\n")}`,
      "",
      `Affected knowledge space: ${gapCollection.name} (slug \`${gapCollection.slug}\`).`,
      `Its crawl sources (JSON):\n${JSON.stringify(sourcesContext)}`,
      "",
      `Source catalog presets (JSON):\n${JSON.stringify(catalogContext)}`,
      `Other knowledge spaces (JSON):\n${JSON.stringify(otherSpaces)}`,
      `Available rerank models (JSON):\n${JSON.stringify(rerankContext)}`,
    ].join("\n"),
    attribution: { phase: "gap-remediation" },
    featureKey: "operator-assist",
  });

  const actions = hydrateRemediation(object, {
    gapSlug: gapCollection.slug,
    gapSpaceName: gapCollection.name,
    spaceSlugs: new Set(spaces.map((s) => s.slug)),
    spaceNameBySlug: new Map(spaces.map((s) => [s.slug, s.name])),
    sourceById: new Map(sources.map((s) => [s.id, { label: s.url }])),
    catalogById: new Map(catalog.map((e) => [e.id, { label: e.label }])),
    rerankById: new Map(rerankModels.map((m) => [m.id, { modelName: m.modelName }])),
  });

  // De-duplicate proposed slugs for any create_space action (needs the DB).
  for (const a of actions) {
    if (a.action.kind === "create_space") {
      a.action.slug = await uniqueCollectionSlug(a.action.slug);
    }
  }

  return {
    ok: true,
    clusterId: cluster.id,
    themeLabel: cluster.themeLabel,
    actions,
    generatedByModelId: modelId,
  };
}

type HydrateContext = {
  gapSlug: string;
  gapSpaceName: string;
  spaceSlugs: Set<string>;
  spaceNameBySlug: Map<string, string>;
  sourceById: Map<string, { label: string }>;
  catalogById: Map<string, { label: string }>;
  rerankById: Map<string, { modelName: string }>;
};

const CRAWL_SCOPES = new Set(["depth_limited", "path_prefix"]);

/**
 * Re-resolve a raw model proposal against source-of-truth: drop catalog ids not
 * in the catalog, crawl source ids not in the gap's space, rerank ids not
 * registered, and target slugs that don't exist; clamp crawl-tune values to
 * their ranges; sanitize create-space slugs (DB de-duplication is the caller's
 * job). Pure (no DB / no LLM) so it is unit-testable.
 */
export function hydrateRemediation(
  raw: GapRemediationProposal,
  ctx: HydrateContext,
): HydratedRemediationAction[] {
  const out: HydratedRemediationAction[] = [];

  for (const a of raw.actions) {
    if (a.kind === "install_catalog_source") {
      const entry = a.entryId ? ctx.catalogById.get(a.entryId) : undefined;
      if (!entry || !a.entryId) continue;
      // A targetSlug must resolve to a real space; otherwise drop the redirect
      // and install into the gap's own space.
      const targetSlug =
        a.targetSlug && ctx.spaceSlugs.has(a.targetSlug) ? a.targetSlug : undefined;
      const targetSpace = targetSlug
        ? (ctx.spaceNameBySlug.get(targetSlug) ?? targetSlug)
        : ctx.gapSpaceName;
      out.push({
        action: {
          kind: "install_catalog_source",
          entryId: a.entryId,
          targetSlug,
          reason: a.reason,
          confidence: a.confidence,
        },
        label: entry.label,
        targetSpace,
        reason: a.reason,
        confidence: a.confidence,
      });
      continue;
    }

    if (a.kind === "tune_crawl") {
      const src = a.sourceId ? ctx.sourceById.get(a.sourceId) : undefined;
      if (!src || !a.sourceId) continue;
      const set: NonNullable<Extract<RemediationAction, { kind: "tune_crawl" }>["set"]> = {};
      if (typeof a.set?.depth === "number")
        set.depth = Math.max(0, Math.min(10, Math.trunc(a.set.depth)));
      if (a.set?.crawlScope && CRAWL_SCOPES.has(a.set.crawlScope)) {
        set.crawlScope = a.set.crawlScope as "depth_limited" | "path_prefix";
      }
      if (typeof a.set?.refreshIntervalMinutes === "number") {
        set.refreshIntervalMinutes = Math.max(
          5,
          Math.min(60 * 24 * 30, Math.trunc(a.set.refreshIntervalMinutes)),
        );
      }
      if (typeof a.set?.autoRefresh === "boolean") set.autoRefresh = a.set.autoRefresh;
      if (Object.keys(set).length === 0) continue; // nothing to change
      out.push({
        action: {
          kind: "tune_crawl",
          sourceId: a.sourceId,
          set,
          reason: a.reason,
          confidence: a.confidence,
        },
        label: src.label,
        targetSpace: ctx.gapSpaceName,
        reason: a.reason,
        confidence: a.confidence,
      });
      continue;
    }

    if (a.kind === "tune_retrieval") {
      const rr = a.rerankModelId ? ctx.rerankById.get(a.rerankModelId) : undefined;
      if (!rr || !a.rerankModelId) continue;
      out.push({
        action: {
          kind: "tune_retrieval",
          rerankModelId: a.rerankModelId,
          reason: a.reason,
          confidence: a.confidence,
        },
        label: rr.modelName,
        targetSpace: ctx.gapSpaceName,
        reason: a.reason,
        confidence: a.confidence,
      });
      continue;
    }

    // create_space
    if (a.name && a.slug && a.audienceDescription) {
      out.push({
        action: {
          kind: "create_space",
          name: a.name,
          slug: slugify(a.slug, "kunskapsyta"),
          audienceDescription: a.audienceDescription,
          exampleQuestions: a.exampleQuestions ?? [],
          reason: a.reason,
          confidence: a.confidence,
        },
        label: a.name,
        targetSpace: a.name,
        reason: a.reason,
        confidence: a.confidence,
      });
    }
  }

  return out;
}

/** Sanitize + de-duplicate a proposed slug against existing collection rows. */
async function uniqueCollectionSlug(base: string): Promise<string> {
  const sanitized = slugify(base, "kunskapsyta");
  if (!(await loadCollectionBySlug(sanitized))) return sanitized;
  for (let i = 2; i < 100; i++) {
    const candidate = `${sanitized}-${i}`.slice(0, 80);
    if (!(await loadCollectionBySlug(candidate))) return candidate;
  }
  return `${sanitized}-${base.length}`.slice(0, 80);
}

// ---------------------------------------------------------------------------
// Apply
// ---------------------------------------------------------------------------

export type ApplyGapRemediationResult = {
  clusterId: string;
  applied: { kind: RemediationAction["kind"]; ok: true }[];
  status: GapClusterRow["status"];
};

export async function applyGapRemediationCommand(
  authz: AuthzContext,
  input: ApplyGapRemediation,
): Promise<ApplyGapRemediationResult> {
  const cluster = await getGapCluster(input.clusterId);
  if (!cluster) throw new Error(`gap_cluster ${input.clusterId} not found`);
  if (!cluster.collectionId) throw new Error(`gap_cluster ${input.clusterId} has no collection`);
  const gapCollection = await loadCollectionById(cluster.collectionId);
  if (!gapCollection) throw new Error(`collection ${cluster.collectionId} not found`);

  const applied: { kind: RemediationAction["kind"]; ok: true }[] = [];
  const appliedAt = new Date().toISOString();
  const summaries: AppliedRemediation[] = [];

  // One orchestration audit row recording the chosen action set; each composed
  // command below lands its own per-resource audit + RBAC check.
  await withAudit(
    {
      action: "admin.gap_cluster.remediate",
      ...actorFields(authz),
      targetType: "gap_cluster",
      targetId: input.clusterId,
      params: { actions: input.actions.map((a) => a.kind), markAddressed: input.markAddressed },
    },
    async () => {
      for (const action of input.actions) {
        summaries.push(await applyOne(authz, action, gapCollection, appliedAt));
        applied.push({ kind: action.kind, ok: true });
      }
    },
  );

  // Record what was applied on the cluster (the resolution trail the drawer
  // shows), then mark it addressed.
  await appendAppliedRemediations(input.clusterId, summaries);

  let status = cluster.status;
  if (input.markAddressed) {
    const updated = await updateGapClusterStatus(input.clusterId, "addressed");
    if (updated) status = updated.status;
  }

  return { clusterId: input.clusterId, applied, status };
}

/**
 * Apply one action via its existing audited command and return a readable
 * summary (label + target space) for the cluster's resolution trail. Labels are
 * resolved here from source-of-truth, not from the (display-only) suggest data.
 */
async function applyOne(
  authz: AuthzContext,
  action: RemediationAction,
  gapCollection: { id: string; slug: string; name: string; externallyManaged: boolean },
  appliedAt: string,
): Promise<AppliedRemediation> {
  if (action.kind === "install_catalog_source") {
    await installCatalogSourceCommand(
      authz,
      InstallCatalogSourceSchema.parse({
        kind: "entry",
        entryId: action.entryId,
        collectionSlug: action.targetSlug ?? gapCollection.slug,
        runNow: true,
      }),
    );
    const label = SOURCE_CATALOG.find((e) => e.id === action.entryId)?.label ?? action.entryId;
    const targetSpace = action.targetSlug
      ? ((await loadCollectionBySlug(action.targetSlug))?.name ?? action.targetSlug)
      : gapCollection.name;
    return { kind: action.kind, label, targetSpace, appliedAt };
  }

  if (action.kind === "tune_crawl") {
    const updated = await updateSourceCommand(
      authz,
      gapCollection.slug,
      action.sourceId,
      action.set,
    );
    return {
      kind: action.kind,
      label: updated?.url ?? action.sourceId,
      targetSpace: gapCollection.name,
      appliedAt,
    };
  }

  if (action.kind === "tune_retrieval") {
    // Enable the reranker on the space's paired knowledge endpoint (the
    // search_knowledge tool's `rerank_model_id` parameter). Idempotent re-set.
    const server = await ensurePairedKnowledgeEndpoint(gapCollection);
    await updateMcpServerParametersCommand(authz, server.slug, {
      ...server.parameterValues,
      rerank_model_id: action.rerankModelId,
    });
    const rerank = await loadRerankModel(action.rerankModelId);
    return {
      kind: action.kind,
      label: rerank?.modelName ?? "rerank",
      targetSpace: gapCollection.name,
      appliedAt,
    };
  }

  // create_space
  await createCollectionCommand(authz, {
    slug: action.slug,
    name: action.name,
    audienceDescription: action.audienceDescription,
    exampleQuestions: action.exampleQuestions,
  });
  return { kind: action.kind, label: action.name, targetSpace: action.name, appliedAt };
}

// ---------------------------------------------------------------------------
// Render (MCP chat card)
// ---------------------------------------------------------------------------

const ACTION_VERB: Record<RemediationAction["kind"], string> = {
  install_catalog_source: "Install source",
  tune_crawl: "Tune crawl",
  tune_retrieval: "Enable rerank",
  create_space: "Create space",
};

/**
 * Readable markdown rendering of a suggest result for MCP chat tool cards.
 * `structuredContent` always carries the raw object regardless.
 */
export function renderGapRemediation(result: unknown): string {
  const r = result as SuggestGapRemediationResult;
  if (!r || r.ok === false) {
    if (r && r.reason === "no_helper_model") {
      return "No helper completion model is configured — set one at /providers (Modeller) before suggesting remediations.";
    }
    return "No remediation could be produced for that gap (cluster not found or not bound to a collection).";
  }
  const lines: string[] = [`## Suggested fixes for "${r.themeLabel}"`, ""];
  if (r.actions.length === 0) {
    lines.push("No concrete action applies to this gap.");
    return lines.join("\n");
  }
  for (const a of r.actions) {
    lines.push(
      `- **${ACTION_VERB[a.action.kind]}: ${a.label}** → ${a.targetSpace} (${a.confidence}) — ${a.reason}`,
    );
  }
  lines.push("");
  lines.push("To apply, call `apply_gap_remediation` with the chosen actions.");
  return lines.join("\n");
}
