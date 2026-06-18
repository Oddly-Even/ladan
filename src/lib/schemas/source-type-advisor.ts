/**
 * Schemas for the source-type advisor — the operator describes the knowledge or
 * material they want to add and gets back a ranked recommendation of which
 * source type fits best (curated / web / push / open-data), each with a reason
 * and a confidence. Shared by the web action
 * (`src/app/actions/source-type-advisor.ts`) and, optionally, the management MCP
 * op (`suggest_source_type`).
 *
 *   - `SuggestSourceType`          — the free-text description (read-only; the
 *     advisor only suggests + routes, it never creates a source).
 *   - `SourceTypeRecommendation`   — the raw `generateObject` output the helper
 *     model returns. NEVER trusted directly: the command clamps each
 *     `sourceType` to the four known literals and drops anything else before
 *     returning it.
 *
 * The routing target is a closed set of four constants, so there is nothing to
 * re-resolve against the DB (unlike space-setup / gap-remediation, which
 * hydrate ids and slugs) — the "hydrate" step is a pure literal clamp.
 */
import { z } from "@/lib/openapi/zod";

/** The four source types the advisor can route the operator into. */
export const SourceTypeSchema = z.enum(["curated", "web", "push", "open-data"]);
export type SourceType = z.infer<typeof SourceTypeSchema>;

export const SuggestSourceTypeShape = {
  description: z
    .string()
    .min(10)
    .max(1000)
    .describe(
      "Natural-language description of the knowledge or material the operator wants to add, e.g. 'our caseworkers' internal rules for handling building-permit exceptions' or 'the municipality's public website'.",
    ),
  locale: z
    .enum(["sv", "en"])
    .optional()
    .describe(
      "Language for the recommendation reasons. Defaults to the deployment's organization language.",
    ),
};

export const SuggestSourceTypeSchema = z
  .object(SuggestSourceTypeShape)
  .openapi("SuggestSourceType");
export type SuggestSourceType = z.infer<typeof SuggestSourceTypeSchema>;

/**
 * Raw helper-model output. `sourceType` stays a permissive string (no enum
 * guarantee) so the command clamps it to {@link SourceTypeSchema} and drops
 * anything invalid — the model can never route to a type that isn't one of the
 * four real create flows.
 */
export const SourceTypeRecommendationSchema = z.object({
  recommendations: z
    .array(
      z.object({
        sourceType: z.string(),
        confidence: z.enum(["high", "medium", "low"]),
        reason: z.string(),
      }),
    )
    .max(6),
});
export type SourceTypeRecommendation = z.infer<typeof SourceTypeRecommendationSchema>;
