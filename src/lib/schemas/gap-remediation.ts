/**
 * Schemas for the gap-remediation assistant — the action half of the Insights
 * loop. A mined `gap_cluster` (a recurring question the knowledge base answers
 * poorly) is turned into concrete, applyable actions: install a catalog source,
 * create a new space, tune a crawl, or enable reranking. Shared by the web
 * action (`src/app/actions/gap-remediation.ts`) and the management MCP ops
 * (`suggest_gap_remediation` / `apply_gap_remediation`).
 *
 *   - `SuggestGapRemediation`        — the cluster id (read-only; produces actions).
 *   - `GapRemediationProposalSchema` — the raw `generateObject` output the helper
 *     model returns. NEVER trusted directly: the command hydrates + re-validates
 *     every id/slug against source-of-truth before returning it.
 *   - `ApplyGapRemediation`          — the operator-selected actions to apply. Each
 *     action re-parses through the relevant install/update schema in the command.
 *
 * The action shape is identical between the (hydrated) suggest output and the
 * apply input: the UI sends the chosen actions back verbatim.
 */
import { z } from "@/lib/openapi/zod";
import { CrawlScopeSchema } from "./crawl-source";

/** Crawl refresh cadence range, mirroring `RefreshIntervalSchema` in crawl-source.ts. */
const RefreshIntervalMinutes = z
  .number()
  .int()
  .min(5)
  .max(60 * 24 * 30);

// ---------------------------------------------------------------------------
// Action variants (shared by suggest output + apply input)
// ---------------------------------------------------------------------------

/** Confidence the model assigns; the autonomous fast-follow gates on "high". */
export const RemediationConfidenceSchema = z.enum(["high", "medium", "low"]);

const ReasonField = z
  .string()
  .min(1)
  .max(500)
  .describe("One sentence on why this action addresses the gap.");

/**
 * Install a curated catalog feed/crawl preset. Targets the gap's own collection
 * by default; `targetSlug` redirects it to a different existing space when the
 * theme belongs elsewhere (the "extend an existing space" lever).
 */
export const InstallCatalogActionSchema = z.object({
  kind: z.literal("install_catalog_source"),
  entryId: z.string().min(1).describe("Catalog entry id (feed/crawl preset) to install."),
  targetSlug: z
    .string()
    .min(1)
    .optional()
    .describe("Existing space to install into. Omit to use the gap's own collection."),
  reason: ReasonField,
  confidence: RemediationConfidenceSchema,
});

/** Adjust a crawl source already linked to the gap's collection. */
export const TuneCrawlActionSchema = z.object({
  kind: z.literal("tune_crawl"),
  sourceId: z.uuid().describe("Crawl source (in the gap's collection) to retune."),
  set: z
    .object({
      depth: z.number().int().min(0).max(10).optional(),
      crawlScope: CrawlScopeSchema.optional(),
      refreshIntervalMinutes: RefreshIntervalMinutes.optional(),
      autoRefresh: z.boolean().optional(),
    })
    .describe("Crawl settings to change. Only the keys present are updated."),
  reason: ReasonField,
  confidence: RemediationConfidenceSchema,
});

/** Enable a reranker on the gap collection's paired knowledge endpoint. */
export const TuneRetrievalActionSchema = z.object({
  kind: z.literal("tune_retrieval"),
  rerankModelId: z.uuid().describe("Registered rerank model to enable for search_knowledge."),
  reason: ReasonField,
  confidence: RemediationConfidenceSchema,
});

/** Create a new knowledge space when the theme is a domain no space serves. */
export const CreateSpaceActionSchema = z.object({
  kind: z.literal("create_space"),
  name: z.string().min(1).max(200),
  slug: z.string().min(1).max(80),
  audienceDescription: z.string().min(1).max(2000),
  exampleQuestions: z.array(z.string().min(1).max(300)).max(12).default([]),
  reason: ReasonField,
  confidence: RemediationConfidenceSchema,
});

export const RemediationActionSchema = z.discriminatedUnion("kind", [
  InstallCatalogActionSchema,
  TuneCrawlActionSchema,
  TuneRetrievalActionSchema,
  CreateSpaceActionSchema,
]);
export type RemediationAction = z.infer<typeof RemediationActionSchema>;

// ---------------------------------------------------------------------------
// Suggest
// ---------------------------------------------------------------------------

export const SuggestGapRemediationShape = {
  clusterId: z.uuid().describe("Gap cluster id (from list_gaps) to remediate."),
};
export const SuggestGapRemediationSchema = z
  .object(SuggestGapRemediationShape)
  .openapi("SuggestGapRemediation");
export type SuggestGapRemediation = z.infer<typeof SuggestGapRemediationSchema>;

/**
 * Raw helper-model output. The model picks ids/slugs from the context it was
 * given; the command drops anything that doesn't resolve, so this shape stays
 * permissive (plain strings, no FK guarantees). It mirrors the apply variants
 * but with loose string ids the hydrator re-resolves.
 */
export const GapRemediationProposalSchema = z.object({
  actions: z
    .array(
      z.object({
        kind: z.enum(["install_catalog_source", "tune_crawl", "tune_retrieval", "create_space"]),
        // install_catalog_source
        entryId: z.string().optional(),
        targetSlug: z.string().nullable().optional(),
        // tune_crawl
        sourceId: z.string().optional(),
        set: z
          .object({
            depth: z.number().nullable().optional(),
            crawlScope: z.string().nullable().optional(),
            refreshIntervalMinutes: z.number().nullable().optional(),
            autoRefresh: z.boolean().nullable().optional(),
          })
          .optional(),
        // tune_retrieval
        rerankModelId: z.string().nullable().optional(),
        // create_space
        name: z.string().optional(),
        slug: z.string().optional(),
        audienceDescription: z.string().optional(),
        exampleQuestions: z.array(z.string()).optional(),
        // common
        reason: z.string(),
        confidence: z.enum(["high", "medium", "low"]),
      }),
    )
    .max(8),
});
export type GapRemediationProposal = z.infer<typeof GapRemediationProposalSchema>;

// ---------------------------------------------------------------------------
// Apply
// ---------------------------------------------------------------------------

export const ApplyGapRemediationShape = {
  clusterId: z.uuid().describe("Gap cluster the actions remediate."),
  actions: z
    .array(RemediationActionSchema)
    .min(1)
    .describe("The hydrated actions (from suggest_gap_remediation) the operator chose to apply."),
  markAddressed: z
    .boolean()
    .default(true)
    .describe("Mark the gap cluster 'addressed' once the actions apply."),
};
export const ApplyGapRemediationSchema = z
  .object(ApplyGapRemediationShape)
  .openapi("ApplyGapRemediation");
export type ApplyGapRemediation = z.infer<typeof ApplyGapRemediationSchema>;
