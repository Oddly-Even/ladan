/**
 * Schemas for AI-assisted tagging with a controlled vocabulary. Shared by the
 * web actions (`src/app/actions/tags.ts`) and the management MCP ops
 * (`suggest_tag_vocabulary` / `apply_tag_vocabulary` / `suggest_resource_tags`
 * / `apply_resource_tags`).
 *
 * Two suggest/apply pairs:
 *   - vocabulary: propose a bounded canonical taxonomy → operator approves it.
 *   - resource tags: classify one resource against the approved set → operator
 *     applies the chosen keys.
 *
 * The `*ProposalSchema` shapes are the RAW helper-model output — never trusted
 * directly. The command hydrates + clamps them (slugify keys, drop anything not
 * in the approved vocabulary) before returning.
 */
import { z } from "@/lib/openapi/zod";

/** Canonical tag key — mirrors `resource_tag.key` / the MCP `TagItemSchema`. */
const TagKey = z
  .string()
  .min(1)
  .max(60)
  .regex(/^[a-z0-9][a-z0-9-]*$/);

/**
 * An EXISTING `resource_tag.key` being merged away. Looser than {@link TagKey}:
 * keys written by other subsystems carry characters the canonical form forbids,
 * e.g. the `:` in `template:knowledge` / `catalog:<id>` or the `_` in
 * `open_eplatform`. Only the merge destination must be canonical.
 */
const ExistingTagKey = z.string().min(1).max(100);

export const TagFacetSchema = z.enum(["topic", "content-type", "audience"]);
export type TagFacet = z.infer<typeof TagFacetSchema>;

// v1 taggables: the two content-bearing resources with existing audited tag
// setters the apply command composes. `data_source` (no setter/audit yet) is a
// follow-up.
export const TaggableResourceTypeSchema = z.enum(["collection", "crawl_source"]);
export type TaggableResourceType = z.infer<typeof TaggableResourceTypeSchema>;

// ---------------------------------------------------------------------------
// Vocabulary — suggest
// ---------------------------------------------------------------------------

export const SuggestVocabularyShape = {
  goal: z
    .string()
    .max(2000)
    .optional()
    .describe("Optional steer, e.g. an organising principle the taxonomy should follow."),
  maxTags: z
    .number()
    .int()
    .min(4)
    .max(60)
    .default(24)
    .describe("Upper bound on the proposed taxonomy size — keeps the tag set small."),
};
export const SuggestVocabularySchema = z
  .object(SuggestVocabularyShape)
  .openapi("SuggestVocabulary");
export type SuggestVocabulary = z.infer<typeof SuggestVocabularySchema>;

/**
 * Raw helper-model output for the taxonomy proposal. The command slugifies
 * `key`, clamps to `maxTags`, drops blanks, and dedupes against existing
 * approved keys before returning.
 */
export const VocabularyProposalSchema = z.object({
  tags: z
    .array(
      z.object({
        key: z.string().describe("Suggested canonical key (slug). The command re-slugifies it."),
        label: z.string().describe("Human display label."),
        description: z.string().optional().describe("One line on what the tag covers."),
        facet: z.string().nullable().optional().describe("topic | content-type | audience."),
        mergeFrom: z
          .array(z.string())
          .optional()
          .describe("Existing off-vocabulary keys this canonical tag should absorb."),
      }),
    )
    .max(60),
});
export type VocabularyProposal = z.infer<typeof VocabularyProposalSchema>;

// ---------------------------------------------------------------------------
// Vocabulary — apply
// ---------------------------------------------------------------------------

export const VocabularyEntrySchema = z.object({
  key: TagKey,
  label: z.string().min(1).max(60),
  description: z.string().max(500).nullable().optional(),
  facet: TagFacetSchema.nullable().optional(),
});
export type VocabularyEntry = z.infer<typeof VocabularyEntrySchema>;

export const AddVocabularyEntryShape = {
  label: z.string().min(1).max(60).describe("Display label; the canonical key is derived from it."),
  description: z
    .string()
    .max(500)
    .nullable()
    .optional()
    .describe("One line on what the tag covers — steers the AI classifier."),
  facet: TagFacetSchema.nullable().optional(),
};
export const AddVocabularyEntrySchema = z
  .object(AddVocabularyEntryShape)
  .openapi("AddVocabularyEntry");
export type AddVocabularyEntry = z.infer<typeof AddVocabularyEntrySchema>;

export const ApplyVocabularyShape = {
  approve: z
    .array(VocabularyEntrySchema)
    .max(60)
    .default([])
    .describe("Vocabulary entries the operator approved — upserted as `approved`."),
  merges: z
    .array(z.object({ from: ExistingTagKey, to: TagKey }))
    .max(200)
    .default([])
    .describe("Rewrite every assignment of `from` to the canonical `to`."),
};
export const ApplyVocabularySchema = z
  .object(ApplyVocabularyShape)
  .refine((v) => v.approve.length > 0 || v.merges.length > 0, {
    message: "Nothing to apply: provide approvals or merges.",
  })
  .openapi("ApplyVocabulary");
export type ApplyVocabulary = z.infer<typeof ApplyVocabularySchema>;

// ---------------------------------------------------------------------------
// Resource tags — suggest
// ---------------------------------------------------------------------------

export const SuggestResourceTagsShape = {
  resourceType: TaggableResourceTypeSchema.describe("The kind of resource to classify."),
  resourceIds: z
    .array(z.uuid())
    .min(1)
    .max(50)
    .describe("One or more resource ids to classify against the approved vocabulary."),
};
export const SuggestResourceTagsSchema = z
  .object(SuggestResourceTagsShape)
  .openapi("SuggestResourceTags");
export type SuggestResourceTags = z.infer<typeof SuggestResourceTagsSchema>;

/** Raw per-resource classification output. Hydrator drops non-approved keys. */
export const ResourceTagProposalSchema = z.object({
  tags: z
    .array(
      z.object({
        key: z.string().describe("An approved vocabulary key that applies to this resource."),
        confidence: z.enum(["high", "medium", "low"]),
        reason: z.string().max(300).describe("One short clause on why it applies."),
      }),
    )
    .max(20),
});
export type ResourceTagProposal = z.infer<typeof ResourceTagProposalSchema>;

// ---------------------------------------------------------------------------
// Resource tags — apply
// ---------------------------------------------------------------------------

export const ApplyResourceTagsShape = {
  resourceType: TaggableResourceTypeSchema,
  resourceId: z.uuid(),
  keys: z
    .array(TagKey)
    .max(20)
    .describe("Approved vocabulary keys to add to the resource (non-approved keys are dropped)."),
};
export const ApplyResourceTagsSchema = z
  .object(ApplyResourceTagsShape)
  .openapi("ApplyResourceTags");
export type ApplyResourceTags = z.infer<typeof ApplyResourceTagsSchema>;

// ---------------------------------------------------------------------------
// Document tags — set (per-document grain, `source_document_tag`)
// ---------------------------------------------------------------------------

export const SetDocumentTagsShape = {
  documentId: z.uuid().describe("Source document id (UUID)."),
  keys: z
    .array(TagKey)
    .max(32)
    .describe(
      "The FULL desired set of operator tags for the document — approved vocabulary keys only (unapproved keys are dropped). Replace-semantics for operator (`user`) tags; pipeline (`system`) tags from push payloads or curated frontmatter are untouched.",
    ),
};
export const SetDocumentTagsSchema = z.object(SetDocumentTagsShape).openapi("SetDocumentTags");
export type SetDocumentTags = z.infer<typeof SetDocumentTagsSchema>;
