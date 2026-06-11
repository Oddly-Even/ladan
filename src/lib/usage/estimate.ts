/**
 * Dry-run cost estimation for retrieval/synthesis tools — the "price tag
 * before the call" that lets a model (or operator) self-budget instead of
 * recursing into the most expensive strategy blind.
 *
 * The estimator walks a tool's *phase plan* (which `usage_event.call_phase`s
 * one invocation produces, and how many of each — derived from the tool's
 * graph structure and the caller's params) and prices each phase from the
 * deployment's own historical averages in the `usage_event` ledger. No price
 * sheet is duplicated here: `cost_total` was denormalized per call at insert
 * time, so the baseline reflects the actual models and content sizes this
 * deployment runs.
 *
 * Phase plans are deliberately coarse heuristics (e.g. deep_retrieve's loop is
 * modeled as a fixed embeds-per-hop), and the output says so: every phase
 * carries its sample count, and the total reports how many phases had any
 * history at all. An estimate over zero history is `null`, never a guess.
 */
import { and, avg, count, gte, isNull, inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { usageEvent } from "@/lib/db/schema";

/** Tools the estimator knows a phase plan for. */
export const ESTIMATABLE_TOOLS = [
  "search_knowledge",
  "deep_retrieve",
  "overview",
  "deep_research",
  "qa",
] as const;
export type EstimatableTool = (typeof ESTIMATABLE_TOOLS)[number];

export type EstimateParams = {
  /** overview: sources summarized in the map phase (default 8). */
  topK?: number;
  /** deep_research: sub-questions planned (default 3). */
  maxSubQuestions?: number;
  /** deep_retrieve / deep_research: retrieve→grade rounds per question (default 2). */
  maxHops?: number;
  /** search_knowledge: whether a reranker is configured on the tool. */
  rerank?: boolean;
};

type PhasePlan = Array<{ phase: string; calls: number }>;

/** Lookback window for the historical baseline. */
const BASELINE_WINDOW_DAYS = 30;

/**
 * Which `call_phase` rows one invocation of the tool produces, and how many.
 * Mirrors the graph structure in `src/lib/llm/graphs/**` — coarse by design
 * (loops are modeled at their defaults, retries are not modeled).
 */
export function phasePlanFor(tool: EstimatableTool, params: EstimateParams = {}): PhasePlan {
  const hops = clampInt(params.maxHops, 1, 5, 2);
  switch (tool) {
    case "search_knowledge":
      return [
        { phase: "search-embed", calls: 1 },
        ...(params.rerank ? [{ phase: "rerank", calls: 1 }] : []),
      ];
    case "deep_retrieve":
      return [
        { phase: "deep-retrieve-analyze", calls: 1 },
        { phase: "search-embed", calls: 2 * hops },
        { phase: "deep-retrieve-grade", calls: hops },
      ];
    case "overview": {
      const sources = clampInt(params.topK, 1, 25, 8);
      return [
        { phase: "search-embed", calls: 1 },
        { phase: "overview-map", calls: sources },
        { phase: "overview-reduce", calls: 1 },
      ];
    }
    case "deep_research": {
      const subQuestions = clampInt(params.maxSubQuestions, 1, 5, 3);
      const perQuestion = phasePlanFor("deep_retrieve", { maxHops: hops });
      return [
        { phase: "deep-research-plan", calls: 1 },
        ...perQuestion.map((p) => ({ phase: p.phase, calls: p.calls * subQuestions })),
        { phase: "deep-research-synthesize", calls: 1 },
      ];
    }
    case "qa":
      // The qa graph's query embedding runs inside searchKnowledge, so it
      // accrues under search-embed (one call per embedding model among the
      // targets; estimated as one).
      return [
        { phase: "search-embed", calls: 1 },
        { phase: "qa-synth", calls: 1 },
      ];
  }
}

export type PhaseBaseline = {
  /** Calls in the lookback window this average is computed over. */
  samples: number;
  avgInputTokens: number;
  avgOutputTokens: number | null;
  /** Mean cost per call, or null when the window has no priced rows. */
  avgCost: number | null;
  /** ISO-4217 of `avgCost`; null when unpriced. */
  currency: string | null;
};

export type PhaseEstimate = {
  phase: string;
  calls: number;
  baseline: PhaseBaseline | null;
  /** `calls × baseline.avgCost`, or null without a priced baseline. */
  estimatedCost: number | null;
};

export type ToolCostEstimate = {
  tool: EstimatableTool;
  phases: PhaseEstimate[];
  /**
   * Sum over phases with a priced baseline. Null when no phase is priced or
   * when baselines mix currencies (we never sum across currencies).
   */
  totalCost: number | null;
  currency: string | null;
  /** Phases with any history / total phases — the estimate's coverage. */
  pricedPhases: number;
  totalPhases: number;
  windowDays: number;
};

/**
 * Estimate one tool call's cost from the deployment's own usage history.
 * Pure read; safe to call from a tool handler on every request.
 */
export async function estimateToolCost(
  tool: EstimatableTool,
  params: EstimateParams = {},
): Promise<ToolCostEstimate> {
  const plan = phasePlanFor(tool, params);
  const phaseNames = [...new Set(plan.map((p) => p.phase))];
  const since = new Date(Date.now() - BASELINE_WINDOW_DAYS * 24 * 60 * 60 * 1000);

  // One aggregate per (phase, currency). Priced rows dominate; the currency
  // grouping exists because cost_total may be NULL (unpriced model) and we
  // must never sum across currencies.
  const rows = await db
    .select({
      phase: usageEvent.callPhase,
      currency: usageEvent.costCurrency,
      samples: count(),
      avgInput: avg(usageEvent.inputTokens),
      avgOutput: avg(usageEvent.outputTokens),
      avgCost: avg(usageEvent.costTotal),
    })
    .from(usageEvent)
    .where(
      and(
        inArray(
          usageEvent.callPhase,
          phaseNames as (typeof usageEvent.callPhase.enumValues)[number][],
        ),
        gte(usageEvent.ts, since),
        isNull(usageEvent.error),
      ),
    )
    .groupBy(usageEvent.callPhase, usageEvent.costCurrency);

  // Per phase, prefer the priced group with the most samples.
  const baselines = new Map<string, PhaseBaseline>();
  for (const row of rows) {
    const candidate: PhaseBaseline = {
      samples: Number(row.samples),
      avgInputTokens: Math.round(Number(row.avgInput ?? 0)),
      avgOutputTokens: row.avgOutput === null ? null : Math.round(Number(row.avgOutput)),
      avgCost: row.avgCost === null ? null : Number(row.avgCost),
      currency: row.currency,
    };
    const existing = baselines.get(row.phase);
    if (!existing) {
      baselines.set(row.phase, candidate);
      continue;
    }
    const candidatePriced = candidate.avgCost !== null;
    const existingPriced = existing.avgCost !== null;
    if (
      (candidatePriced && !existingPriced) ||
      (candidatePriced === existingPriced && candidate.samples > existing.samples)
    ) {
      baselines.set(row.phase, candidate);
    }
  }

  const phases: PhaseEstimate[] = plan.map((p) => {
    const baseline = baselines.get(p.phase) ?? null;
    const estimatedCost =
      baseline?.avgCost === null || baseline === undefined || baseline === null
        ? null
        : roundCost(baseline.avgCost * p.calls);
    return { phase: p.phase, calls: p.calls, baseline, estimatedCost };
  });

  const priced = phases.filter((p) => p.estimatedCost !== null);
  const currencies = new Set(priced.map((p) => p.baseline!.currency));
  const singleCurrency = currencies.size === 1 ? [...currencies][0]! : null;
  const totalCost =
    priced.length > 0 && singleCurrency !== null
      ? roundCost(priced.reduce((acc, p) => acc + p.estimatedCost!, 0))
      : null;

  return {
    tool,
    phases,
    totalCost,
    currency: totalCost !== null ? singleCurrency : null,
    pricedPhases: phases.filter((p) => p.baseline !== null).length,
    totalPhases: phases.length,
    windowDays: BASELINE_WINDOW_DAYS,
  };
}

function clampInt(value: number | undefined, min: number, max: number, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

/** 8 decimal places — matches the ledger's numeric(18,8) precision. */
function roundCost(value: number): number {
  return Math.round(value * 1e8) / 1e8;
}
