/**
 * Morgonbriefen — shared types.
 *
 * The brief is a typed segment AST, never free markup: composition builds
 * `BriefSegment[]` from facts + i18n fragments, and every `link` href is
 * derived from a verified data object (LLM output can only *reference* facts,
 * see `enrich.ts`). The hard anatomy caps (≤2 paragraphs, ≤3 actions, ≤1
 * primary) are enforced in code by `clampModel` in `compose.ts`.
 */
import type { InstanceChainState } from "@/lib/chain/chain-state";
import type { SurfacedQueue } from "@/lib/queue/surfaced";
import type { TopQuestionRow, WeakQueryRow } from "@/lib/analytics/query-signal";
import type { ServiceLifecycleCounts } from "@/lib/services/command-view";

// ---------------------------------------------------------------------------
// Facts — everything the brief may talk about, loaded once per render.
// A facet is `null` when the operator's ability can't see it: composition
// treats null as "not visible", never as "healthy".
// ---------------------------------------------------------------------------

export type BriefFacts = {
  /** Mutation abilities that decide which actions render as buttons vs links. */
  can: { manageHealth: boolean; manageApiKey: boolean; manageSettings: boolean };
  /** Reporting day `YYYY-MM-DD` in `REPORTING_TIME_ZONE`. */
  day: string;
  now: Date;
  /** Last visit on an EARLIER reporting day — drives the dateline gap. */
  prevVisitAt: Date | null;
  trackingEnabled: boolean;
  chain: InstanceChainState;
  /** The space the brief narrates: the one indexing right now, else the first operator space. */
  space: { slug: string; name: string; createdAt: Date | null } | null;
  /** Aggregate over queued + running crawl runs (mode 02's progress chip). */
  indexing: {
    active: boolean;
    pagesDone: number;
    /** Sum of `pages_to_crawl`; null when any active run has no estimate. */
    pagesTotal: number | null;
    sourceTitle: string | null;
    sourceHref: string | null;
  } | null;
  /** Most recently succeeded source — the "receipts" chip material. */
  lastSuccess: { title: string; href: string | null; at: Date } | null;
  /** Sources whose last run failed (0 = the "0 fel" receipt). */
  sourceFailures: number;
  /** Label of the connected chat tool ("Eneo", "OpenWebUI", …), never hardcoded. */
  toolLabel: string | null;
  /**
   * Aggregate service lifecycle counts (active services only) — the brief's
   * service status dot and the calm gate read THESE, never queue health. Null
   * when the caller can't read services.
   */
  services: {
    total: number;
    counts: ServiceLifecycleCounts;
    /**
     * Set only when exactly one service is in flight and nothing else needs
     * the operator — i.e. when the Översikt ledger is already showing that
     * service's name, lifecycle, and next action one block up. The composer
     * reads it as "this fact is already on screen": mode 02 drops its own
     * prose instead of restating it in the kunskapsyta vocabulary, and the
     * chain's åtkomst step points into the service that owns the channel
     * rather than at a bare grant outside the aggregate.
     */
    soleOngoing: { name: string; href: string } | null;
  } | null;
  queues: {
    failed: number;
    delayed: number;
    /** Queues holding failed OR delayed jobs — the retry action's targets. */
    retryQueues: SurfacedQueue[];
    /** Collections/sources the failed jobs touch (deduped, capped). */
    affected: string[];
  } | null;
  providerFaults: number | null;
  caps: { exceeded: number; warning: number } | null;
  cost: { totals: Array<{ currency: string; costTotal: number }> } | null;
  queries: {
    /** Days covered by `total`/`weak` — the gap since the previous visit, capped at 7. */
    windowDays: number;
    total: number;
    weak: WeakQueryRow[];
    top: TopQuestionRow[];
  } | null;
  gaps: Array<{
    id: string;
    theme: string;
    suggestedAction: string | null;
    queryCount: number;
  }> | null;
};

// ---------------------------------------------------------------------------
// Mode — deterministic life-phase resolution (data rules, never the LLM).
// ---------------------------------------------------------------------------

export type BriefMode =
  | { kind: "empty" } // 01 — tom instans
  | { kind: "building"; receipt: boolean } // 02 — under uppbyggnad (receipt: åtkomst klar, indexering pågår)
  | { kind: "untracked" } // 03 — i drift utan spårning
  | { kind: "operating"; calm: boolean }; // 04 — full drift

// ---------------------------------------------------------------------------
// Model — the composed brief the page renders.
// ---------------------------------------------------------------------------

/** One inline piece of brief prose. `link.href` always comes from a fact object. */
export type BriefSegment =
  | { kind: "text"; text: string }
  | { kind: "strong"; text: string }
  | { kind: "link"; text: string; href: string }
  | { kind: "chip"; text: string; tone: "success" | "warning" | "brand" };

/**
 * The LLM-authored layer for mode 04 (full drift): a headline as text/ref
 * segments plus optional paragraph lead-ins. Stored on `morning_brief.enrichment`
 * after hydration — refs already resolved to labeled, verified segments.
 */
export type BriefEnrichment = {
  headline: BriefSegment[];
  p1Lead?: string;
  p2Lead?: string;
};

export type BriefActionBehavior =
  | { type: "href"; href: string }
  | { type: "retryJobs"; queues: SurfacedQueue[] }
  | { type: "enableTracking" }
  | { type: "piiDialog" };

export type BriefAction = {
  id: string;
  label: string;
  primary: boolean;
  behavior: BriefActionBehavior;
};

export type ChainStepKey = "sources" | "space" | "access" | "tools";
export type ChainStepState = "done" | "active" | "missing" | "todo";

export type BriefSection =
  | { kind: "none" }
  /** Mode 01: the four concepts as numbered steps; `nextStep` gets the yellow marker. */
  | { kind: "chainIntro"; nextStep: ChainStepKey }
  /** Mode 02: the same four steps as a live status list. */
  | {
      kind: "chainSteps";
      steps: Array<{
        key: ChainStepKey;
        state: ChainStepState;
        title: string;
        detail: string | null;
        action: { label: string; href: string } | null;
      }>;
    }
  /** Mode 03: ghost preview — static, labeled, never clickable. */
  | { kind: "ghostPreview" }
  /** Mode 04: most-asked questions, weak ones in warning tone. */
  | {
      kind: "questions";
      heading: string;
      rows: Array<{ text: string; count: number; weak: boolean; href: string }>;
    };

export type BriefFooterDot = {
  key: "services" | "system" | "masking" | "cost";
  tone: "positive" | "warning" | "negative";
  label: string;
};

export type BriefModel = {
  mode: BriefMode;
  /**
   * The dateline in two parts. `stamp` is the machine stamp ("måndag 13 juli
   * · 14:32") and renders as the mono uppercase eyebrow; `gap` is a sentence
   * ("sedan du var här i fredags") and renders sentence-case beside it —
   * uppercase is reserved for labels, and a clause in caps reads slower.
   */
  dateline: { stamp: string; gap: string };
  headline: BriefSegment[];
  /** Hard cap 2 — enforced by `clampModel`. */
  paragraphs: BriefSegment[][];
  /** Hard cap 3, at most one primary — enforced by `clampModel`. */
  actions: BriefAction[];
  section: BriefSection;
  footer: { dots: BriefFooterDot[]; statusHref: string | null };
};

/**
 * Rendering-free i18n surface for composition: the page wires next-intl's
 * `getTranslations("Brief")` + `getFormatter()`, unit tests pass stubs. Keeps
 * `composeBrief` pure and locale-agnostic.
 */
export type BriefI18n = {
  t: (key: string, values?: Record<string, string | number | Date>) => string;
  /** "måndag 13 juli" — weekday + day + month in the UI locale. */
  formatDate: (d: Date) => string;
  /** "14:32". */
  formatTime: (d: Date) => string;
  /** "för en kvart sedan" — relative to now. */
  formatRelative: (d: Date) => string;
  /** "juli" — the month name alone (the cost dot). */
  formatMonth: (d: Date) => string;
  /** "12,40 kr" / "€1.20". */
  formatCurrency: (amount: number, currency: string) => string;
};
