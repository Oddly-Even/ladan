import { z } from "@/lib/openapi/zod";

export const CollectionSlugSchema = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/, {
    message: "slug must be lowercase letters, digits, and hyphens (no leading/trailing hyphen)",
  });

/**
 * End-user-facing audience metadata (org-language, operator-authored). Relayed
 * verbatim to chat users by the `describe_scope` tool and the per-grant launch
 * kit — see `docs/consuming-servers.md`.
 */
const AudienceDescriptionSchema = z.string().min(1).max(2000).openapi({
  description:
    "Plain-language description of what this knowledge space helps with, shown to end users by the describe_scope tool and the launch kit. Org-language, not localized.",
});
const ExampleQuestionsSchema = z.array(z.string().min(1).max(300)).max(12).openapi({
  description:
    "Example questions end users could ask against this collection ('prova att fråga …' suggestions).",
});

export const CollectionCreateSchema = z
  .object({
    slug: CollectionSlugSchema,
    name: z.string().min(1).max(200),
    /**
     * Optional. When omitted, the server uses the embedding model flagged
     * `is_default = true` (see `POST /api/embedding-models/{id}/set-default`).
     * Returns 400 if omitted AND no default has been set on the deployment.
     */
    embeddingModelId: z.uuid().optional(),
    /**
     * Optional end-user-facing audience metadata, settable at create time. The
     * space-setup assistant fills these from its proposal; the plain create
     * dialog leaves them out and the operator edits them later.
     */
    audienceDescription: AudienceDescriptionSchema.optional(),
    exampleQuestions: ExampleQuestionsSchema.optional(),
    /**
     * Domain (`dept:*` collection tag) to file this collection under. Optional
     * for admins (omit ⇒ shared/global). **Required** for a `scoped_editor`,
     * who must pick one of their own domains — enforced in
     * `createCollectionCommand`, which also applies the tag.
     */
    domainKey: z.string().min(1).max(80).optional(),
  })
  .openapi("CollectionCreate");

export const CollectionPublicSchema = z
  .object({
    id: z.uuid(),
    slug: z.string(),
    name: z.string(),
    embeddingModelId: z.uuid(),
    externallyManaged: z.boolean().openapi({
      description:
        "`true` when an upstream integration provisioned this collection. Lifecycle hint, not an authorization gate — the operator UI still allows edits + deletes but collapses these rows into an accordion.",
    }),
    audienceDescription: AudienceDescriptionSchema.nullable(),
    exampleQuestions: ExampleQuestionsSchema.nullable(),
    createdAt: z.iso.datetime(),
  })
  .openapi("CollectionPublic");

/**
 * Patch shape for editing an existing Collection — the name plus the
 * end-user-facing audience metadata (pass null to clear). `slug` is
 * intentionally immutable (upstream hosts + MCP tools store the
 * URL or the collection id, and operators who paste `/mcp/{slug}` into a
 * host config shouldn't have their links broken by an in-place rename),
 * and `embeddingModelId` swaps are deferred to Phase 2 (the embedding
 * migration job — `[[project-ladan-stack]]` memory has the design).
 */
export const CollectionUpdateSchema = z
  .object({
    name: z.string().min(1).max(200).optional(),
    audienceDescription: AudienceDescriptionSchema.nullable().optional(),
    exampleQuestions: ExampleQuestionsSchema.nullable().optional(),
  })
  .openapi("CollectionUpdate");

/**
 * The full set of operator domains (`dept:*` collection tags) a collection
 * belongs to. Replace-semantics — backfill an untagged collection, transfer it
 * between domains, or co-file it in several. Empty clears all domains (shared).
 */
export const CollectionDomainsShape = {
  domainKeys: z.array(z.string().min(1).max(80)).max(32),
};
export const CollectionDomainsSchema = z.object(CollectionDomainsShape);
export type CollectionDomains = z.infer<typeof CollectionDomainsSchema>;

export type CollectionCreate = z.infer<typeof CollectionCreateSchema>;
export type CollectionUpdate = z.infer<typeof CollectionUpdateSchema>;
export type CollectionPublicSerialized = z.infer<typeof CollectionPublicSchema>;
