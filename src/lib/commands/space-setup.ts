/**
 * Space-setup assistant — the goal-first controller shared by the web wizard
 * (`src/app/actions/space-setup.ts`) and the management MCP ops
 * (`suggest_space_setup` / `apply_space_setup`).
 *
 * `suggestSpaceSetupCommand` is read-only: it asks the deployment helper model
 * for a proposal (existing matches + a new space + a recommended source set)
 * and then HYDRATES it against source-of-truth — every entry id, slug, and
 * municipality is re-resolved, and anything the model invented is dropped. The
 * model never drives a mutation.
 *
 * `applySpaceSetupCommand` composes the EXISTING commands
 * (`createCollectionCommand` + `installCatalogSourceCommand`), so each created
 * resource carries its own audit row and RBAC check — this command adds no new
 * machinery, only orchestration.
 */
import type { AuthzContext } from "@/lib/auth/authz-context";
import { loadDefaultHelperCompletionModel } from "@/lib/providers/completion-models";
import { runHelperObject } from "@/lib/ai-helpers/helper-completion";
import { listCollectionsWithStats, loadCollectionBySlug } from "@/lib/providers/collections";
import { loadMcpServerById } from "@/lib/mcp/mcp-servers";
import { resolveOrgContext } from "@/lib/openwebui/defaults";
import { listCatalogEntries, SOURCE_CATALOG } from "@/lib/source-catalog";
import type { DatasetProviderId } from "@/lib/source-catalog";
import { findMunicipalityByName, searchMunicipalities } from "@/lib/municipalities";
import { slugify } from "@/lib/text/slug";
import { SpaceSetupProposalSchema } from "@/lib/schemas/space-setup";
import type {
  ApplySpaceSetup,
  SpaceSetupProposal,
  SuggestSpaceSetup,
} from "@/lib/schemas/space-setup";
import { InstallCatalogSourceSchema } from "@/lib/schemas/source-catalog";
import { createCollectionCommand } from "./collections";
import { updateMcpServerParametersCommand } from "./mcp-servers";
import { installCatalogSourceCommand, type InstallCatalogSourceResult } from "./source-catalog";
import { listRunsForSource, runPageCountsForRuns } from "@/lib/sources/crawl-runs";
import { db } from "@/lib/db/client";
import { sourceDocument } from "@/lib/db/schema";
import { count, eq } from "drizzle-orm";

// ---------------------------------------------------------------------------
// Suggest
// ---------------------------------------------------------------------------

export type HydratedSpaceSetupProposal = {
  /** Existing kunskapsytor the operator could reuse instead of creating new. */
  existingMatches: {
    slug: string;
    name: string;
    relevance: "strong" | "partial";
    reason: string;
  }[];
  /** The proposed new space — slug already de-duplicated against existing rows. */
  newSpace: {
    slug: string;
    name: string;
    audienceDescription: string;
    exampleQuestions: string[];
  };
  /** Catalog feed/crawl presets to install ("hard" — one-click installable). */
  catalogEntries: {
    entryId: string;
    kind: "feed" | "crawl";
    provider: string;
    label: string;
    description: string;
    reason: string;
  }[];
  /** Catalog dataset entries ("soft" — the operator fills provider params on apply). */
  datasets: {
    entryId: string;
    providerId: DatasetProviderId;
    provider: string;
    label: string;
    description: string;
    reason: string;
  }[];
  /** Resolved municipality e-service portal, or null when none was detected. */
  eservice: { url: string; name: string; municipalityName: string } | null;
};

export type SuggestSpaceSetupResult =
  | { ok: false; reason: "no_helper_model" }
  | { ok: true; proposal: HydratedSpaceSetupProposal; generatedByModelId: string };

const SYSTEM_PROMPT = [
  "You help a public-sector operator set up a knowledge space (kunskapsyta) in a Swedish RAG platform.",
  "Given the operator's goal and the platform's current state, produce a setup proposal.",
  "",
  "Rules:",
  "- existingMatches: ONLY use slugs from the provided existing spaces. Mark relevance 'strong' when the space clearly already serves the goal, 'partial' when it overlaps. Return an empty array if none are relevant. Give a one-line reason for each.",
  "- newSpace: propose a concise display name, a URL-safe slug (lowercase letters, digits, hyphens), a 1-3 sentence end-user-facing audienceDescription, and 3-6 example questions an end user could ask. Write name, audienceDescription, and exampleQuestions in the requested OUTPUT LANGUAGE.",
  "- catalogEntries: choose feed/crawl catalog entries (by entryId) whose topic/sector fits the goal. Give a one-line reason for each. Only use entryIds present in the catalog.",
  "- datasets: choose dataset catalog entries (by entryId) only when statistics are genuinely relevant to the goal. Only use entryIds present in the catalog.",
  "- municipalityName: if the goal names a specific Swedish municipality (e.g. 'Sundsvalls invånare'), output its short name (e.g. 'Sundsvall'); otherwise null.",
  "- Never invent ids or slugs that are not in the provided context.",
].join("\n");

export async function suggestSpaceSetupCommand(
  authz: AuthzContext,
  input: SuggestSpaceSetup,
): Promise<SuggestSpaceSetupResult> {
  authz.require("read", "Collection");

  const helper = await loadDefaultHelperCompletionModel();
  if (!helper) return { ok: false, reason: "no_helper_model" };

  const [spaces, org] = await Promise.all([listCollectionsWithStats(), resolveOrgContext()]);
  const locale = input.locale ?? org.language;
  const catalog = listCatalogEntries();

  const existingContext = spaces.map((s) => ({
    slug: s.slug,
    name: s.name,
    description: s.audienceDescription,
    tags: s.tags.map((t) => t.label),
    documents: s.sourceCount + s.fileCount,
  }));
  const catalogContext = catalog.map((e) => ({
    entryId: e.id,
    kind: e.kind,
    provider: e.provider,
    label: e.label,
    description: e.description,
    sectors: [...e.sectors],
  }));

  const { object, modelId } = await runHelperObject({
    helperModelId: helper.id,
    schema: SpaceSetupProposalSchema,
    system: SYSTEM_PROMPT,
    prompt: [
      `Output language: ${locale === "en" ? "English" : "Swedish"}.`,
      `Organization: ${org.organizationName || "(unnamed)"}.`,
      "",
      `Goal: ${input.goal}`,
      "",
      `Existing knowledge spaces (JSON):\n${JSON.stringify(existingContext)}`,
      "",
      `Source catalog (JSON):\n${JSON.stringify(catalogContext)}`,
    ].join("\n"),
    attribution: { phase: "space-setup" },
    featureKey: "operator-assist",
  });

  // Hydrate against source-of-truth (pure), then de-duplicate the slug (DB).
  const proposal = hydrateSpaceSetupProposal(
    object,
    spaces.map((s) => ({ slug: s.slug, name: s.name })),
  );
  proposal.newSpace.slug = await uniqueCollectionSlug(proposal.newSpace.slug);

  return { ok: true, generatedByModelId: modelId, proposal };
}

/**
 * Re-resolve a raw model proposal against source-of-truth: drop existing-match
 * slugs that don't exist, drop catalog/dataset ids not in the catalog, classify
 * them by their real kind, and resolve the municipality to a verified portal.
 * Pure (no DB) so it is unit-testable — the slug is only sanitized here, not
 * de-duplicated (that needs a collection lookup; the caller does it).
 */
export function hydrateSpaceSetupProposal(
  raw: SpaceSetupProposal,
  spaces: { slug: string; name: string }[],
): HydratedSpaceSetupProposal {
  const bySlug = new Map(spaces.map((s) => [s.slug, s]));
  const existingMatches = raw.existingMatches.flatMap((m) => {
    const space = bySlug.get(m.slug);
    return space
      ? [{ slug: space.slug, name: space.name, relevance: m.relevance, reason: m.reason }]
      : [];
  });

  const catalogById = new Map(SOURCE_CATALOG.map((e) => [e.id, e]));
  const catalogEntries = raw.catalogEntries.flatMap((c) => {
    const entry = catalogById.get(c.entryId);
    if (!entry || (entry.kind !== "feed" && entry.kind !== "crawl")) return [];
    return [
      {
        entryId: entry.id,
        kind: entry.kind,
        provider: entry.provider,
        label: entry.label,
        description: entry.description,
        reason: c.reason,
      },
    ];
  });
  const datasets = raw.datasets.flatMap((d) => {
    const entry = catalogById.get(d.entryId);
    if (!entry || entry.kind !== "dataset") return [];
    return [
      {
        entryId: entry.id,
        providerId: entry.providerId,
        provider: entry.provider,
        label: entry.label,
        description: entry.description,
        reason: d.reason,
      },
    ];
  });

  let eservice: HydratedSpaceSetupProposal["eservice"] = null;
  if (raw.municipalityName) {
    const m =
      findMunicipalityByName(raw.municipalityName) ??
      searchMunicipalities(raw.municipalityName, 1)[0] ??
      null;
    const portal = m ? (m.verifiedPortals[0] ?? m.portalCandidates[0] ?? null) : null;
    if (m && portal) eservice = { url: portal, name: m.name, municipalityName: m.name };
  }

  return {
    existingMatches,
    newSpace: {
      slug: slugify(raw.newSpace.slug, "kunskapsyta"),
      name: raw.newSpace.name,
      audienceDescription: raw.newSpace.audienceDescription,
      exampleQuestions: raw.newSpace.exampleQuestions,
    },
    catalogEntries,
    datasets,
    eservice,
  };
}

/** Sanitize + de-duplicate a proposed slug against existing collection rows. */
async function uniqueCollectionSlug(base: string): Promise<string> {
  const sanitized = slugify(base, "kunskapsyta");
  if (!(await loadCollectionBySlug(sanitized))) return sanitized;
  for (let i = 2; i < 100; i++) {
    const candidate = `${sanitized}-${i}`.slice(0, 80);
    if (!(await loadCollectionBySlug(candidate))) return candidate;
  }
  return `${sanitized}-${Date.now()}`.slice(0, 80);
}

// ---------------------------------------------------------------------------
// Apply
// ---------------------------------------------------------------------------

export type ApplySpaceSetupResult = {
  slug: string;
  collectionId: string;
  mcpServerId: string;
  /** Slug of the collection's auto-paired knowledge endpoint. */
  mcpServerSlug: string;
  installed: InstallCatalogSourceResult[];
};

export async function applySpaceSetupCommand(
  authz: AuthzContext,
  input: ApplySpaceSetup,
): Promise<ApplySpaceSetupResult> {
  // Exactly one target: reuse an existing space, or create a new one.
  if (Boolean(input.reuseSlug) === Boolean(input.newSpace)) {
    throw new Error("provide exactly one of reuseSlug or newSpace");
  }

  // Resolve the target space — either the existing one to reuse, or a freshly
  // created one (audited admin.collection.create + paired endpoint).
  let slug: string;
  let collectionId: string;
  let mcpServerId: string;
  let mcpServerSlug: string;
  // Current params of the paired endpoint — the base the capability merge below
  // spreads onto so existing keys (collections, enable_file_ingest, an already
  // chosen file model) survive.
  let mcpServerParams: Record<string, unknown>;
  if (input.reuseSlug) {
    authz.require("read", "Collection");
    const existing = await loadCollectionBySlug(input.reuseSlug);
    if (!existing) throw new Error(`collection ${input.reuseSlug} not found`);
    if (!existing.pairedMcpServerId) {
      throw new Error(`collection ${input.reuseSlug} has no paired knowledge endpoint`);
    }
    const server = await loadMcpServerById(existing.pairedMcpServerId);
    if (!server) throw new Error(`collection ${input.reuseSlug} has no paired knowledge endpoint`);
    slug = existing.slug;
    collectionId = existing.id;
    mcpServerId = server.id;
    mcpServerSlug = server.slug;
    mcpServerParams = server.parameterValues ?? {};
  } else {
    const created = await createCollectionCommand(authz, {
      slug: input.newSpace!.slug,
      name: input.newSpace!.name,
      embeddingModelId: input.embeddingModelId,
      audienceDescription: input.newSpace!.audienceDescription,
      exampleQuestions: input.newSpace!.exampleQuestions,
    });
    slug = created.collection.slug;
    collectionId = created.collection.id;
    mcpServerId = created.mcpServer.id;
    mcpServerSlug = created.mcpServer.slug;
    mcpServerParams = created.mcpServer.parameterValues ?? {};
  }

  // Turn the operator's "what can this assistant do?" choices into endpoint tool
  // toggles — the paired endpoint is search-only by default, so this is what
  // actually makes datasets / file-upload materialize (the grant capability is
  // only a filter over what the endpoint exposes). Merge onto existing params so
  // nothing is clobbered; the resolve pipeline in the command derives the
  // uploaded-file embedding model from the collections and back-fills default
  // completion/groundedness models. Idempotent on reuse.
  const caps = input.capabilities;
  if (caps && (caps.enableTabular || caps.enableFileUpload)) {
    const next: Record<string, unknown> = { ...mcpServerParams };
    if (caps.enableTabular) next.enable_tabular = true;
    if (caps.enableFileUpload) {
      next.enable_file_upload = true;
      // Preserve an already-configured chat model on the reuse path.
      if (next.file_completion_model_id == null && caps.fileCompletionModelId) {
        next.file_completion_model_id = caps.fileCompletionModelId;
      }
    }
    await updateMcpServerParametersCommand(authz, mcpServerSlug, next);
  }

  // Install each chosen source INTO the new space. Re-parse through the install
  // schema so per-kind requirements are enforced and defaults applied, exactly
  // as the standalone install_catalog_source op would. Each call audits.
  const installed: InstallCatalogSourceResult[] = [];

  for (const entryId of input.catalogEntryIds) {
    installed.push(
      await installCatalogSourceCommand(
        authz,
        InstallCatalogSourceSchema.parse({
          kind: "entry",
          entryId,
          collectionSlug: slug,
          runNow: input.runNow,
        }),
      ),
    );
  }

  if (input.eservice) {
    installed.push(
      await installCatalogSourceCommand(
        authz,
        InstallCatalogSourceSchema.parse({
          kind: "eservice",
          url: input.eservice.url,
          name: input.eservice.name,
          collectionSlug: slug,
          runNow: input.runNow,
        }),
      ),
    );
  }

  for (const ds of input.datasets) {
    installed.push(
      await installCatalogSourceCommand(
        authz,
        InstallCatalogSourceSchema.parse({
          kind: "dataset",
          entryId: ds.entryId,
          name: ds.name,
          collectionSlug: slug,
          municipalityCodes: ds.municipalityCodes,
          kpiGroupIds: ds.kpiGroupIds,
          tableIds: ds.tableIds,
          subject: ds.subject,
          filters: ds.filters,
          refreshIntervalMinutes: ds.refreshIntervalMinutes,
          runNow: input.runNow,
        }),
      ),
    );
  }

  return { slug, collectionId, mcpServerId, mcpServerSlug, installed };
}

// ---------------------------------------------------------------------------
// Indexing status (post-apply progress for the wizard's live status panel)
// ---------------------------------------------------------------------------

/** A source whose first ingest the wizard wants to track. */
export type SetupSourceRef = {
  sourceId: string;
  kind: InstallCatalogSourceResult["kind"];
  title: string;
};

export type SetupSourceStatus = SetupSourceRef & {
  /** queued ⇒ enqueued, not started; running ⇒ fetching/indexing; done ⇒ first
   * pass landed content; failed ⇒ the run errored. */
  state: "queued" | "running" | "done" | "failed";
  /** Documents/pages indexed so far (best-effort, for an "X pages" chip). */
  indexedCount: number;
};

/**
 * Live indexing status for the sources a `apply_space_setup` just installed.
 * Read-only — the wizard polls this on the post-apply screen so the operator
 * sees freshly-added sources move queued → running → done in the background
 * (testing the corpus itself happens in the operator's own chat client).
 *
 * Crawl-backed sources (entry/eservice/dataportal) track their `crawl_run`;
 * dataset sources have no run row (they land files off the file-ingest queue),
 * so progress is derived from how many `source_document` rows exist yet.
 */
export async function setupSourcesStatusCommand(
  authz: AuthzContext,
  sources: SetupSourceRef[],
): Promise<SetupSourceStatus[]> {
  authz.require("read", "Collection");

  return Promise.all(
    sources.map(async (source): Promise<SetupSourceStatus> => {
      if (source.kind === "dataset") {
        const [row] = await db
          .select({ n: count() })
          .from(sourceDocument)
          .where(eq(sourceDocument.dataSourceId, source.sourceId));
        const indexedCount = row?.n ?? 0;
        return { ...source, state: indexedCount > 0 ? "done" : "running", indexedCount };
      }

      // Crawl-backed: the most recent run (ordered desc) is this install's run.
      const runs = await listRunsForSource(source.sourceId);
      const latest = runs[0];
      if (!latest) return { ...source, state: "queued", indexedCount: 0 };

      const counts = (await runPageCountsForRuns([latest.id])).get(latest.id);
      const indexedCount = counts?.indexed ?? 0;
      const state: SetupSourceStatus["state"] =
        latest.status === "completed"
          ? "done"
          : latest.status === "failed" || latest.status === "cancelled"
            ? "failed"
            : latest.status === "running"
              ? "running"
              : "queued";
      return { ...source, state, indexedCount };
    }),
  );
}

/**
 * Readable markdown rendering of a suggest result for MCP chat tool cards.
 * Used as the management op's `present`; structuredContent always carries the
 * raw object regardless.
 */
export function renderSpaceSetupSuggestion(result: unknown): string {
  const r = result as SuggestSpaceSetupResult;
  if (!r || r.ok === false) {
    return "No helper completion model is configured — set one at /providers (Modeller) before using the space-setup assistant.";
  }
  const p = r.proposal;
  const lines: string[] = [];

  if (p.existingMatches.length > 0) {
    lines.push("## Existing knowledge spaces that match");
    for (const m of p.existingMatches) {
      lines.push(`- **${m.name}** (\`${m.slug}\`, ${m.relevance}) — ${m.reason}`);
    }
    lines.push("");
  }

  lines.push("## Proposed new knowledge space");
  lines.push(`- **Name:** ${p.newSpace.name} (\`${p.newSpace.slug}\`)`);
  lines.push(`- **Description:** ${p.newSpace.audienceDescription}`);
  if (p.newSpace.exampleQuestions.length > 0) {
    lines.push(`- **Example questions:** ${p.newSpace.exampleQuestions.join(" · ")}`);
  }
  lines.push("");

  if (p.catalogEntries.length > 0) {
    lines.push("## Recommended sources");
    for (const c of p.catalogEntries) {
      lines.push(`- **${c.label}** (\`${c.entryId}\`) — ${c.reason}`);
    }
    lines.push("");
  }
  if (p.eservice) {
    lines.push(`## E-service portal\n- **${p.eservice.municipalityName}** — ${p.eservice.url}`);
    lines.push("");
  }
  if (p.datasets.length > 0) {
    lines.push("## Suggested datasets (need provider parameters)");
    for (const d of p.datasets) {
      lines.push(`- **${d.label}** (\`${d.entryId}\`, ${d.providerId}) — ${d.reason}`);
    }
    lines.push("");
  }

  lines.push(
    "To apply: create the space (`create_collection`) then install each source (`install_catalog_source`), or call `apply_space_setup` to do it in one step.",
  );
  return lines.join("\n");
}
