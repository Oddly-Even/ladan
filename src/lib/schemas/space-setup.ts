/**
 * Schemas for the goal-first space-setup assistant — the operator describes a
 * purpose in natural language and gets back existing kunskapsytor that match
 * plus a proposed new one with a recommended source set. Shared by the web
 * wizard (`src/app/actions/space-setup.ts`) and the management MCP ops
 * (`suggest_space_setup` / `apply_space_setup`).
 *
 *   - `SuggestSpaceSetup`  — the goal (read-only; produces a proposal).
 *   - `SpaceSetupProposal` — the raw `generateObject` output the helper model
 *     returns. NEVER trusted directly: the command hydrates + re-validates every
 *     id/slug/municipality against source-of-truth before returning it.
 *   - `ApplySpaceSetup`    — the operator-edited subset that actually creates the
 *     collection and installs the chosen sources.
 */
import { z } from "@/lib/openapi/zod";
import { CollectionSlugSchema } from "./collection";
import { InstallCatalogSourceShape } from "./source-catalog";

// ---------------------------------------------------------------------------
// Suggest
// ---------------------------------------------------------------------------

export const SuggestSpaceSetupShape = {
  goal: z
    .string()
    .min(10)
    .max(1000)
    .describe(
      "Natural-language description of what the operator wants to build, e.g. 'an assistant that answers Sundsvall residents' questions about building permits'.",
    ),
  locale: z
    .enum(["sv", "en"])
    .optional()
    .describe(
      "Language for the proposed name/description/example questions. Defaults to the deployment's organization language.",
    ),
};

export const SuggestSpaceSetupSchema = z
  .object(SuggestSpaceSetupShape)
  .openapi("SuggestSpaceSetup");
export type SuggestSpaceSetup = z.infer<typeof SuggestSpaceSetupSchema>;

/**
 * Raw helper-model output. The model picks `entryId`s and a `slug` from the
 * context it was given; the command drops anything that doesn't resolve, so
 * this shape stays permissive (plain strings, no FK guarantees).
 */
export const SpaceSetupProposalSchema = z.object({
  existingMatches: z.array(
    z.object({
      slug: z.string(),
      relevance: z.enum(["strong", "partial"]),
      reason: z.string(),
    }),
  ),
  newSpace: z.object({
    name: z.string().min(1).max(200),
    slug: z.string().min(1).max(80),
    audienceDescription: z.string().min(1).max(2000),
    exampleQuestions: z.array(z.string().min(1).max(300)).max(12),
  }),
  catalogEntries: z.array(z.object({ entryId: z.string(), reason: z.string() })),
  datasets: z.array(z.object({ entryId: z.string(), reason: z.string() })),
  municipalityName: z.string().nullable(),
});
export type SpaceSetupProposal = z.infer<typeof SpaceSetupProposalSchema>;

// ---------------------------------------------------------------------------
// Apply
// ---------------------------------------------------------------------------

export const NewSpaceInputSchema = z.object({
  slug: CollectionSlugSchema,
  name: z.string().min(1).max(200),
  audienceDescription: z.string().min(1).max(2000).optional(),
  exampleQuestions: z.array(z.string().min(1).max(300)).max(12).optional(),
});

/**
 * One dataset install in an apply request — a catalog dataset entry plus the
 * provider parameters the operator filled in (the helper model never invents
 * municipality codes / table ids; the wizard collects them via the existing
 * dataset-params UI). Field schemas are reused from the install schema so the
 * two surfaces validate datasets identically.
 */
export const DatasetInstallItemSchema = z.object({
  entryId: z.string().min(1),
  name: z.string().min(1).max(200),
  municipalityCodes: InstallCatalogSourceShape.municipalityCodes,
  kpiGroupIds: InstallCatalogSourceShape.kpiGroupIds,
  tableIds: InstallCatalogSourceShape.tableIds,
  subject: InstallCatalogSourceShape.subject,
  filters: InstallCatalogSourceShape.filters,
  refreshIntervalMinutes: InstallCatalogSourceShape.refreshIntervalMinutes,
});
export type DatasetInstallItem = z.infer<typeof DatasetInstallItemSchema>;

export const EserviceInstallSchema = z.object({
  url: z.string().url(),
  name: z.string().min(1).max(200),
});

export const ApplySpaceSetupShape = {
  newSpace: NewSpaceInputSchema.optional().describe(
    "The new knowledge space to create. Provide this OR reuseSlug (exactly one).",
  ),
  reuseSlug: CollectionSlugSchema.optional().describe(
    "Reuse an existing knowledge space (its slug) instead of creating one — install the chosen sources into it. Mutually exclusive with newSpace.",
  ),
  embeddingModelId: z
    .uuid()
    .optional()
    .describe(
      "Embedding model for the new space. Ignored when reuseSlug is set. Omit to use the deployment default.",
    ),
  catalogEntryIds: z
    .array(z.string().min(1))
    .default([])
    .describe(
      "Catalog feed/crawl entry ids (from suggest_space_setup) to install into the new space.",
    ),
  eservice: EserviceInstallSchema.nullable()
    .optional()
    .describe(
      "Open ePlatform e-service portal to install (url + municipality name), or null to skip.",
    ),
  datasets: z
    .array(DatasetInstallItemSchema)
    .default([])
    .describe("Catalog dataset entries to install, each with its provider parameters."),
  runNow: z
    .boolean()
    .default(true)
    .describe("Queue the first crawl/pull for each installed source immediately."),
  capabilities: z
    .object({
      enableTabular: z
        .boolean()
        .default(false)
        .describe(
          "Expose the dataset tools (list/inspect/query/assert_dataset) for csv/xlsx files in the space.",
        ),
      enableFileUpload: z
        .boolean()
        .default(false)
        .describe(
          "Let callers upload ad-hoc files in chat and ask about them (qa/summarize + inspect_table/query_table for uploaded csv/xlsx).",
        ),
      fileCompletionModelId: z
        .uuid()
        .optional()
        .describe(
          "Completion model for uploaded-file qa/summarize. Omit to use the deployment default. Required (via pick or default) when enableFileUpload is true.",
        ),
    })
    .optional()
    .describe(
      "What the target space's paired knowledge endpoint should expose beyond search. Applied to the paired endpoint (both new and reuse) — search is always on.",
    ),
};

export const ApplySpaceSetupSchema = z.object(ApplySpaceSetupShape).openapi("ApplySpaceSetup");
export type ApplySpaceSetup = z.infer<typeof ApplySpaceSetupSchema>;
