/**
 * Morgonbriefen enrichment job — runs on the eval worker (`brief-enrich`).
 *
 * The page enqueues one job per (day, locale, signature) cache miss; this side
 * generates the headline + lead-ins with the helper-default completion model,
 * hydrates the output against the facts snapshot carried on the job (never a
 * re-read — the snapshot is what the visiting operator was allowed to see),
 * and writes the cache row. Every failure path lands `status: "failed"` so
 * the page keeps rendering the templated brief — generation can never block
 * or break the page.
 */
import { loadDefaultHelperCompletionModel } from "@/lib/providers/completion-models";
import { HelperCompletionError, runHelperObject } from "@/lib/ai-helpers/helper-completion";
import { FeatureDisabledError } from "@/lib/usage/feature-settings";
import { CostCapExceededError } from "@/lib/usage/cost-caps";
import { logger } from "@/lib/logger";
import { BriefEnrichmentSchema, buildBriefRefs, hydrateBriefEnrichment } from "./enrich";
import type { BriefFactsSnapshot } from "./signature";
import { pruneBriefCache, readBriefCache, writeBriefResult, type BriefLocale } from "./cache";

const log = logger.child({ component: "brief-enrich" });

export type BriefEnrichJobData = {
  day: string;
  locale: BriefLocale;
  signature: string;
  snapshot: BriefFactsSnapshot;
};

export type BriefEnrichResult = { status: "ready" | "failed" | "stale" };

export async function runBriefEnrichJob(data: BriefEnrichJobData): Promise<BriefEnrichResult> {
  // The facts moved on (or another job already finished) — this job is stale.
  const row = await readBriefCache(data.day, data.locale);
  if (!row || row.factsSignature !== data.signature) return { status: "stale" };
  if (row.status === "ready") return { status: "ready" };

  const helper = await loadDefaultHelperCompletionModel();
  if (!helper) {
    await writeBriefResult(data.day, data.locale, data.signature, null);
    return { status: "failed" };
  }

  try {
    const { object } = await runHelperObject({
      helperModelId: helper.id,
      schema: BriefEnrichmentSchema,
      system: systemPrompt(data.locale),
      prompt: buildPrompt(data.snapshot),
      attribution: { phase: "brief-headline" },
      featureKey: "operator-assist",
      maxOutputTokens: 600,
      temperature: 0.4,
    });
    const hydrated = hydrateBriefEnrichment(object, data.snapshot);
    if (!hydrated) {
      log.warn(
        { day: data.day, locale: data.locale },
        "enrichment failed hydration — template stands",
      );
    }
    await writeBriefResult(data.day, data.locale, data.signature, hydrated);
    await pruneBriefCache();
    return { status: hydrated ? "ready" : "failed" };
  } catch (err) {
    if (
      err instanceof HelperCompletionError ||
      err instanceof FeatureDisabledError ||
      err instanceof CostCapExceededError
    ) {
      log.warn({ err: err.message }, "brief enrichment unavailable — template stands");
      await writeBriefResult(data.day, data.locale, data.signature, null);
      return { status: "failed" };
    }
    throw err;
  }
}

function systemPrompt(locale: BriefLocale): string {
  return [
    "You write the headline and transition sentences for a Swedish municipal knowledge platform's morning brief.",
    locale === "sv"
      ? "Write in Swedish. Address the operator as 'du', formal-but-plain municipal register."
      : "Write in English, plain professional register.",
    "The headline is ONE sentence that passes judgement — a conclusion, never a bare number without interpretation.",
    'Refer to a data object (the space, a weak question, the job backlog, the query total) ONLY via a {"ref": "<id>"} piece using ids from AVAILABLE REFS. Never write link text or URLs yourself.',
    "Mention only numbers that literally appear in FACTS. Never invent counts, dates, or names.",
    "p1Lead / p2Lead are OPTIONAL single transition sentences that will be prepended to fact paragraphs about (1) broken/delayed work and (2) knowledge gaps. Omit them unless they add flow.",
    "Priority when facts compete: broken things first, then weak/unanswered questions, then receipts.",
  ].join("\n");
}

function buildPrompt(snapshot: BriefFactsSnapshot): string {
  const refs = [...buildBriefRefs(snapshot).entries()].map(([id, r]) => ({
    id,
    label: r.label,
  }));
  return [
    "FACTS (the only truth you may use):",
    JSON.stringify(snapshot, null, 2),
    "",
    "AVAILABLE REFS (the only objects you may reference):",
    JSON.stringify(refs, null, 2),
  ].join("\n");
}
