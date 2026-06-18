/**
 * Source-type advisor — steers an operator toward the right source type for the
 * knowledge they want to add. Shared by the web action
 * (`src/app/actions/source-type-advisor.ts`) and, optionally, the management MCP
 * op (`suggest_source_type`).
 *
 * `suggestSourceTypeCommand` is read-only: it asks the deployment helper model
 * to rank which of the four source types (curated / web / push / open-data)
 * best fits a free-text description, then CLAMPS each recommendation to the four
 * known literals (the model can never name a fifth type). Unlike space-setup /
 * gap-remediation it does not hydrate ids or slugs — the routing target is a
 * closed constant set, and the advisor only suggests + routes. It never creates
 * a source; the four existing create flows do that, so there is no apply command
 * and no audit row. The web action is its only caller (no MCP op).
 */
import type { AuthzContext } from "@/lib/auth/authz-context";
import { loadDefaultHelperCompletionModel } from "@/lib/providers/completion-models";
import { runHelperObject } from "@/lib/ai-helpers/helper-completion";
import { resolveOrgContext } from "@/lib/openwebui/defaults";
import {
  SourceTypeRecommendationSchema,
  SourceTypeSchema,
  type SourceType,
  type SourceTypeRecommendation,
  type SuggestSourceType,
} from "@/lib/schemas/source-type-advisor";

// ---------------------------------------------------------------------------
// Suggest
// ---------------------------------------------------------------------------

export type SourceTypeAdvice = {
  sourceType: SourceType;
  confidence: "high" | "medium" | "low";
  reason: string;
};

export type SuggestSourceTypeResult =
  | { ok: false; reason: "no_helper_model" }
  | { ok: true; recommendations: SourceTypeAdvice[]; generatedByModelId: string };

const SYSTEM_PROMPT = [
  "You help a public-sector operator pick the right SOURCE TYPE for knowledge they want to add to a",
  "Swedish RAG knowledge platform. You are given a free-text description of the material. Rank which",
  "of the four source types below fit best.",
  "",
  "Source types (use ONLY these exact `sourceType` values):",
  "- curated: hand-authored markdown documents (Open Knowledge Format) the operator writes directly in",
  "  the UI. Best for what the agency knows but no website or open dataset captures: internal guidance,",
  "  exceptions, routines, and caseworker practice. Choose this for tacit, judgement-based know-how.",
  "- web: crawl a public website or sitemap. Best when the knowledge already lives on a reachable web",
  "  page or site and just needs to be indexed.",
  "- push: an external system upserts documents into the platform over the REST API. Best for content",
  "  that lives in another system of record (a DMS, an intranet, SharePoint) and should stay in sync.",
  "- open-data: ready-made Swedish government open-data feeds, e-services, and statistical datasets",
  "  from the source catalog. Best when the need is public, structured, official data.",
  "",
  "Rules: rank by fit, most-fitting first. Give one short `reason` sentence and a `confidence`",
  "(high/medium/low) per recommendation. Include only types that plausibly fit (you may return one).",
  "Never invent a source type outside the four values above. Do not name any specific vendor product.",
].join("\n");

export async function suggestSourceTypeCommand(
  authz: AuthzContext,
  input: SuggestSourceType,
): Promise<SuggestSourceTypeResult> {
  authz.require("read", "Collection");

  const helper = await loadDefaultHelperCompletionModel();
  if (!helper) return { ok: false, reason: "no_helper_model" };

  const org = await resolveOrgContext();
  const locale = input.locale ?? org.language;

  const { object, modelId } = await runHelperObject({
    helperModelId: helper.id,
    schema: SourceTypeRecommendationSchema,
    system: SYSTEM_PROMPT,
    prompt: [
      `Output language for the reasons: ${locale === "en" ? "English" : "Swedish"}.`,
      "",
      `The operator wants to add:\n${input.description}`,
    ].join("\n"),
    attribution: { phase: "source-type-advisor" },
    featureKey: "operator-assist",
  });

  return {
    ok: true,
    recommendations: hydrateSourceTypeRecommendation(object),
    generatedByModelId: modelId,
  };
}

const CONFIDENCE_RANK: Record<SourceTypeAdvice["confidence"], number> = {
  high: 0,
  medium: 1,
  low: 2,
};

/**
 * Clamp a raw model proposal to the four real source types: drop any
 * `sourceType` that isn't one of the known literals, de-duplicate (keeping the
 * first/highest-confidence mention), and sort by confidence. Pure (no DB / no
 * LLM) so it is unit-testable.
 */
export function hydrateSourceTypeRecommendation(raw: SourceTypeRecommendation): SourceTypeAdvice[] {
  const seen = new Set<SourceType>();
  const out: SourceTypeAdvice[] = [];
  for (const r of raw.recommendations) {
    const parsed = SourceTypeSchema.safeParse(r.sourceType);
    if (!parsed.success || seen.has(parsed.data)) continue;
    seen.add(parsed.data);
    out.push({ sourceType: parsed.data, confidence: r.confidence, reason: r.reason });
  }
  return out.sort((a, b) => CONFIDENCE_RANK[a.confidence] - CONFIDENCE_RANK[b.confidence]);
}
