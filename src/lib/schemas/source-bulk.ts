import { z } from "zod";

/** The five source kinds a collection's catalog can hold. */
export const SourceKindSchema = z.enum(["web", "file", "curated", "dataset", "push"]);

/**
 * Selector for a cross-kind bulk op. `explicit` carries the chosen rows
 * (page-scoped selection); `all` re-resolves every matching id server-side
 * (the "Markera alla N i ytan" escalation) so the client never ships hundreds
 * of ids. `type` narrows `all` to one kind (the focused single-type view).
 */
export const BulkSourceSelectorSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("explicit"),
    items: z
      .array(z.object({ kind: SourceKindSchema, id: z.string().uuid() }))
      .min(1)
      .max(1000),
  }),
  z.object({
    mode: z.literal("all"),
    type: SourceKindSchema.optional(),
  }),
]);

export const BulkSourceCatalogSchema = z.object({
  op: z.enum(["reindex", "delete"]),
  selector: BulkSourceSelectorSchema,
});

export const BulkSourceCatalogShape = BulkSourceCatalogSchema.shape;
export type BulkSourceCatalogInput = z.infer<typeof BulkSourceCatalogSchema>;
export type BulkSourceSelector = z.infer<typeof BulkSourceSelectorSchema>;
export type BulkSourceCatalogResult = {
  ok: number;
  failed: number;
  skipped: number;
};
