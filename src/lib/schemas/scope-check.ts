import { z } from "@/lib/openapi/zod";
import { CrawlScopeSchema, CrawlTypeSchema } from "./crawl-source";

const SourceMatchSchema = z.object({
  id: z.uuid(),
  url: z.string().url(),
  crawlType: CrawlTypeSchema,
  depth: z.number().int(),
  crawlScope: CrawlScopeSchema,
  refreshIntervalMinutes: z.number().int(),
  pagesIndexed: z.number().int(),
  linkedHere: z.boolean(),
});

export const ScopeCheckResponseSchema = z
  .object({
    input: z.object({
      url: z.string(),
      normalized: z.string().nullable(),
    }),
    targetModel: z
      .object({
        id: z.string(),
        name: z.string(),
      })
      .nullable(),
    sameModel: z.object({
      pagesUnderPrefix: z.number().int(),
      exact: SourceMatchSchema.nullable(),
      ancestor: SourceMatchSchema.nullable(),
      descendants: z.array(SourceMatchSchema).max(5),
    }),
    otherModels: z.object({
      pagesUnderPrefix: z.number().int(),
      matches: z.array(
        SourceMatchSchema.extend({
          relationship: z.enum(["exact", "ancestor", "descendant"]),
          embeddingModelName: z.string(),
        }),
      ),
    }),
  })
  .openapi("ScopeCheckResponse");

export type ScopeCheckResponse = z.infer<typeof ScopeCheckResponseSchema>;
export type SourceMatch = z.infer<typeof SourceMatchSchema>;
