/**
 * Brief composition — pure assembly of `BriefModel` from facts + mode.
 *
 * Copy comes from the `Brief` i18n namespace as single messages with light
 * square-bracket tags (`[strong]…[/strong]`, `[source]…[/source]`, `[q]…[/q]`)
 * that `segments()` parses into the typed AST — locale word order stays free
 * while links/chips stay code-generated (every href originates from a fact
 * object, never from text). Square brackets because next-intl reserves
 * `<tag>` syntax for `t.rich`, which can't return a typed AST.
 *
 * The anatomy caps are LAW here, not prompt requests: `clampModel` slices to
 * ≤2 paragraphs / ≤3 actions / ≤1 primary and throws in non-production when a
 * builder overruns, so tests catch violations before operators do.
 *
 * Priority when facts compete for the room: trasigt (failed/delayed jobs,
 * provider faults, cost caps) → weak/unanswered questions → aging content →
 * receipts. A calm day COLLAPSES the brief (three sentences, zero actions) —
 * shorter is the feature.
 */
import type {
  BriefAction,
  BriefEnrichment,
  BriefFacts,
  BriefI18n,
  BriefMode,
  BriefModel,
  BriefSection,
  BriefSegment,
} from "./types";
import { REPORTING_TIME_ZONE } from "@/lib/usage/period";
import { datelineGap } from "./visits";

const MAX_PARAGRAPHS = 2;
const MAX_ACTIONS = 3;

export function composeBrief(
  facts: BriefFacts,
  mode: BriefMode,
  i18n: BriefI18n,
  enrichment?: BriefEnrichment | null,
): BriefModel {
  const draft =
    mode.kind === "empty"
      ? composeEmpty(facts, i18n)
      : mode.kind === "building"
        ? composeBuilding(facts, mode.receipt, i18n)
        : mode.kind === "untracked"
          ? composeUntracked(facts, i18n)
          : composeOperating(facts, mode.calm, i18n, enrichment ?? null);
  return clampModel({ ...draft, mode });
}

// ---------------------------------------------------------------------------
// 01 · Tom instans — the brief IS the onboarding. No zeros, no KPIs.
// ---------------------------------------------------------------------------

function composeEmpty(facts: BriefFacts, i18n: BriefI18n): Omit<BriefModel, "mode"> {
  const { t } = i18n;
  return {
    dateline: dateline(facts, i18n, t("dateline.firstVisit")),
    headline: [text(t("empty.headline"))],
    paragraphs: [segments(t("empty.p1"), {}), segments(t("empty.p2"), {})],
    actions: [
      {
        id: "build",
        label: t("empty.actionBuild"),
        primary: true,
        // The service builder is THE getting-started journey — the operator
        // describes a service, uploads documents, and publishes; the chain
        // primitives (and manual source creation) stay backstage on their
        // own pages.
        behavior: { type: "href", href: "/services/new" },
      },
    ],
    section: { kind: "none" },
    footer: footer(facts, i18n, { statusLink: false }),
  };
}

// ---------------------------------------------------------------------------
// 02 · Under uppbyggnad — chain incomplete or first indexing in flight.
// ---------------------------------------------------------------------------

function composeBuilding(
  facts: BriefFacts,
  receipt: boolean,
  i18n: BriefI18n,
): Omit<BriefModel, "mode"> {
  const { t } = i18n;
  const spaceName = facts.space?.name ?? t("chain.step.space");
  const spaceHref = facts.space ? `/collections/${facts.space.slug}` : null;
  const sole = facts.services?.soleOngoing ?? null;

  // The ledger one block up already names this service, states that it is a
  // draft, and offers its next step. Repeating all three here — in the
  // kunskapsyta vocabulary, with the same name linked to a DIFFERENT object —
  // is what made Översikt read as nagging. So the brief narrates the service
  // in one line and lets the chain below carry the detail.
  if (sole && !receipt) {
    return {
      dateline: dateline(facts, i18n, gapPhrase(facts, i18n), { withTime: true }),
      headline: segments(t("building.headlineService", { service: sole.name }), {
        service: (label) => link(label, sole.href),
      }),
      paragraphs: [],
      actions: [],
      section: buildingSection(facts, i18n),
      footer: footer(facts, i18n, { statusLink: false }),
    };
  }

  const headline = receipt
    ? [
        text(
          facts.toolLabel
            ? t("building.headlineReceipt", { tool: facts.toolLabel })
            : t("building.headlineReceiptNoTool"),
        ),
      ]
    : segments(t("building.headline", { space: spaceName }), {
        space: (label) => (spaceHref ? link(label, spaceHref) : text(label)),
      });

  const paragraphs: BriefSegment[][] = [];
  if (facts.indexing?.active) {
    const progress =
      facts.indexing.pagesTotal !== null
        ? t("building.progressPages", {
            done: facts.indexing.pagesDone,
            total: facts.indexing.pagesTotal,
          })
        : t("building.progressPagesNoTotal", { done: facts.indexing.pagesDone });
    paragraphs.push(
      segments(
        t("building.p1", { source: facts.indexing.sourceTitle ?? t("building.sourceFallback") }),
        {
          source: (label) =>
            facts.indexing?.sourceHref ? link(label, facts.indexing.sourceHref) : strong(label),
          progress: () => chip(progress, "brand"),
        },
      ),
    );
  } else {
    paragraphs.push(
      segments(t("building.p1Ready", { space: spaceName }), {
        space: (label) => (spaceHref ? link(label, spaceHref) : strong(label)),
      }),
    );
  }
  if (receipt) {
    paragraphs.push(
      segments(
        facts.toolLabel
          ? t("building.p2Receipt", { tool: facts.toolLabel })
          : t("building.p2ReceiptNoTool"),
        { access: (label) => link(label, "/api-keys") },
      ),
    );
  } else if (facts.chain.firstBroken === "tools") {
    paragraphs.push(
      segments(t("building.p2Tools"), { tools: (label) => link(label, "/integrations") }),
    );
  } else {
    paragraphs.push(
      segments(t("building.p2"), { access: (label) => link(label, accessHref(facts)) }),
    );
  }

  return {
    // Always the visit gap, never the space's age: a section headed "Sedan
    // sist" that opens with "din yta skapades för två veckor sedan" promises
    // news and delivers a reproach.
    dateline: dateline(facts, i18n, gapPhrase(facts, i18n), { withTime: true }),
    headline,
    paragraphs,
    actions: [
      {
        id: "connect-chat",
        label: t("building.actionConnectChat"),
        primary: true,
        behavior: { type: "href", href: "/integrations" },
      },
      {
        id: "use-mcp",
        label: t("building.actionUseMcp"),
        primary: false,
        behavior: { type: "href", href: "/api-keys" },
      },
    ],
    section: buildingSection(facts, i18n),
    footer: footer(facts, i18n, { statusLink: false }),
  };
}

/**
 * Where "skapa åtkomst" sends the operator. When one service owns the journey
 * it is that service's own page — the service aggregate owns its channel, and
 * minting a grant at /api-keys instead produces an åtkomst outside it.
 */
function accessHref(facts: BriefFacts): string {
  return facts.services?.soleOngoing?.href ?? "/api-keys?new=1";
}

function buildingSection(facts: BriefFacts, i18n: BriefI18n): BriefSection {
  const { t } = i18n;
  const indexing = facts.indexing?.active ?? false;
  const accessDone = facts.chain.deliveries.total > 0;
  const toolsLive = facts.chain.deliveries.active + (facts.chain.deliveries.outOfSync ?? 0) > 0;

  const sourceTitle = facts.indexing?.sourceTitle ?? null;
  const progressDetail = indexing
    ? facts.indexing!.pagesTotal !== null
      ? t("building.stepIndexing", {
          done: facts.indexing!.pagesDone,
          total: facts.indexing!.pagesTotal,
        })
      : t("building.stepIndexingNoTotal", { done: facts.indexing!.pagesDone })
    : null;

  return {
    kind: "chainSteps",
    steps: [
      {
        key: "sources",
        state: "done",
        title: sourceTitle
          ? `${t("chain.step.sources")} · ${sourceTitle}`
          : t("chain.step.sources"),
        detail: indexing ? t("building.stepSourceCrawling") : t("building.stepSourceDone"),
        action: null,
      },
      {
        key: "space",
        state: indexing ? "active" : "done",
        title: facts.space
          ? `${t("chain.step.space")} · ${facts.space.name}`
          : t("chain.step.space"),
        detail: progressDetail ?? t("building.stepSpaceDone"),
        action: null,
      },
      {
        key: "access",
        state: accessDone ? "done" : "missing",
        title: accessDone
          ? t("chain.step.access")
          : `${t("chain.step.access")} — ${t("building.stepMissing")}`,
        detail: t("chain.step.accessDetail"),
        action:
          accessDone || !facts.can.manageApiKey
            ? null
            : { label: t("building.stepCreateAccess"), href: accessHref(facts) },
      },
      {
        key: "tools",
        state: toolsLive ? "done" : "todo",
        title: toolsLive
          ? t("chain.step.tools")
          : `${t("chain.step.tools")} — ${t("building.stepNotConnected")}`,
        detail: t("chain.step.toolsDetail"),
        action:
          accessDone && !toolsLive
            ? { label: t("building.stepConnect"), href: "/integrations" }
            : null,
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// 03 · I drift utan spårning — content flows, questions pass unseen.
// ---------------------------------------------------------------------------

function composeUntracked(facts: BriefFacts, i18n: BriefI18n): Omit<BriefModel, "mode"> {
  const { t } = i18n;

  const receiptChip =
    facts.sourceFailures === 0
      ? t("chips.noErrors")
      : t("chips.sourceFailures", { count: facts.sourceFailures });
  const p1 = facts.lastSuccess
    ? segments(
        t("untracked.p1", {
          source: facts.lastSuccess.title,
          time: i18n.formatTime(facts.lastSuccess.at),
        }),
        {
          source: (label) =>
            facts.lastSuccess?.href ? link(label, facts.lastSuccess.href) : strong(label),
          receipt: () => chip(receiptChip, facts.sourceFailures === 0 ? "success" : "warning"),
        },
      )
    : segments(t("untracked.p1NoRun"), {});

  // Non-admins can't flip the instance toggle — the privacy answer stays one
  // click away, but the brief never offers a button that would just 403.
  const actions: BriefAction[] = [
    ...(facts.can.manageSettings
      ? [
          {
            id: "enable-tracking",
            label: t("untracked.actionEnable"),
            primary: true,
            behavior: { type: "enableTracking" },
          } satisfies BriefAction,
        ]
      : []),
    {
      id: "pii",
      label: t("untracked.actionPii"),
      primary: false,
      behavior: { type: "piiDialog" },
    },
  ];

  return {
    dateline: dateline(facts, i18n, gapPhrase(facts, i18n)),
    headline: [
      text(
        facts.toolLabel
          ? t("untracked.headline", { tool: facts.toolLabel })
          : t("untracked.headlineNoTool"),
      ),
    ],
    paragraphs: [
      p1,
      segments(
        facts.toolLabel ? t("untracked.p2", { tool: facts.toolLabel }) : t("untracked.p2NoTool"),
        {},
      ),
    ],
    actions,
    section: { kind: "ghostPreview" },
    footer: footer(facts, i18n, { statusLink: true }),
  };
}

// ---------------------------------------------------------------------------
// 04 · Full drift — conclusion over the period; broken first, then gaps.
// ---------------------------------------------------------------------------

function composeOperating(
  facts: BriefFacts,
  calm: boolean,
  i18n: BriefI18n,
  enrichment: BriefEnrichment | null,
): Omit<BriefModel, "mode"> {
  const { t } = i18n;
  const q = facts.queries;
  const window = windowPhrase(facts, i18n);
  const base = {
    dateline: dateline(facts, i18n, gapPhrase(facts, i18n)),
    section: questionsSection(facts, i18n),
    footer: footer(facts, i18n, { statusLink: true }),
  };

  // Calm day: three sentences, zero actions. Shorter is the feature. Zero
  // questions get their own phrasing — "0 frågor, alla fick bra svar" reads
  // as a contradiction. Calm never claims "allt i synk" while services are
  // still being built — ongoing work is stated as ongoing.
  if (calm) {
    const total = q?.total ?? 0;
    const c = facts.services?.counts;
    const ongoingServices = c ? c.draft + c.building + c.updating : 0;
    const paragraph = [
      text(
        total > 0
          ? t("operating.pCalm", { count: total, window })
          : t("operating.pCalmNoQuestions", { window }),
      ),
    ];
    if (ongoingServices > 0) {
      paragraph.push(text(` ${t("operating.pCalmOngoing", { count: ongoingServices })}`));
    }
    return {
      ...base,
      headline: [
        text(t(ongoingServices > 0 ? "operating.headlineCalmOngoing" : "operating.headlineCalm")),
      ],
      paragraphs: [paragraph],
      actions: [],
    };
  }

  const brokenJobs = (facts.queues?.failed ?? 0) + (facts.queues?.delayed ?? 0);
  const weakCount = q?.weak.length ?? 0;

  // Headline: LLM enrichment when the cache holds a text for THESE facts,
  // otherwise the templated conclusion. Both obey "conclusion, never a bare
  // number" — and zero questions never leads the sentence ("svarade på 0
  // frågor" reads as a malfunction, not a conclusion).
  const total = q?.total ?? 0;
  const headline =
    enrichment?.headline && enrichment.headline.length > 0
      ? enrichment.headline
      : weakCount > 0
        ? segments(t("operating.headlineWeak", { count: total, window, weak: weakCount }), {
            q: (label) => link(label, "/insights/queries"),
          })
        : brokenJobs > 0
          ? total > 0
            ? segments(t("operating.headlineBroken", { count: total, window, jobs: brokenJobs }), {
                q: (label) => link(label, "/insights/queries"),
              })
            : segments(t("operating.headlineBrokenNoQuestions", { jobs: brokenJobs }), {})
          : total > 0
            ? segments(t("operating.headlineSteady", { count: total, window }), {
                q: (label) => link(label, "/insights/queries"),
              })
            : segments(t("operating.headlineSteadyNoQuestions", { window }), {});

  // Paragraph 1 — trasigt först, alltid med konsekvensen. Receipts ride along
  // as chips, never their own paragraph.
  const receiptChip =
    facts.sourceFailures === 0
      ? chip(t("chips.noErrors"), "success")
      : chip(t("chips.sourceFailures", { count: facts.sourceFailures }), "warning");
  const p1: BriefSegment[] = [];
  if (enrichment?.p1Lead) p1.push(text(`${enrichment.p1Lead} `));
  if (brokenJobs > 0) {
    const affected = facts.queues?.affected ?? [];
    p1.push(
      ...segments(
        t("operating.p1Broken", {
          source: facts.lastSuccess?.title ?? t("building.sourceFallback"),
          jobs: brokenJobs,
          affected:
            affected.length > 0 ? listPhrase(affected, i18n) : t("operating.affectedFallback"),
        }),
        {
          source: (label) =>
            facts.lastSuccess?.href ? link(label, facts.lastSuccess.href) : strong(label),
          receipt: () => receiptChip,
          jobs: (label) => chip(label, "warning"),
        },
      ),
    );
  } else if ((facts.providerFaults ?? 0) > 0) {
    p1.push(
      ...segments(t("operating.p1Faults", { count: facts.providerFaults ?? 0 }), {
        faults: (label) => chip(label, "warning"),
      }),
    );
  } else if ((facts.caps?.exceeded ?? 0) > 0) {
    p1.push(...segments(t("operating.p1Caps"), { caps: (label) => link(label, "/costs") }));
  } else {
    p1.push(
      ...segments(
        t("operating.p1Steady", {
          source: facts.lastSuccess?.title ?? t("building.sourceFallback"),
          time: facts.lastSuccess ? i18n.formatTime(facts.lastSuccess.at) : "",
        }),
        {
          source: (label) =>
            facts.lastSuccess?.href ? link(label, facts.lastSuccess.href) : strong(label),
          receipt: () => receiptChip,
        },
      ),
    );
  }

  // Paragraph 2 — kunskapsluckor: weak questions + the nearest suggested fix.
  const p2: BriefSegment[] = [];
  if (enrichment?.p2Lead) p2.push(text(`${enrichment.p2Lead} `));
  if (weakCount > 0 && q) {
    p2.push(text(t("operating.p2Lead", { count: weakCount, window })));
    q.weak.slice(0, 3).forEach((w, idx, arr) => {
      p2.push(link(`”${w.text}”`, `/insights/queries?q=${encodeURIComponent(w.text)}`));
      if (idx < arr.length - 2) p2.push(text(", "));
      else if (idx === arr.length - 2) p2.push(text(` ${t("operating.listAnd")} `));
    });
    p2.push(text(t("operating.p2Tail")));
    const suggestion = facts.gaps?.find((g) => g.suggestedAction)?.suggestedAction;
    if (suggestion) p2.push(text(` ${t("operating.p2Suggestion", { suggestion })}`));
  } else if ((facts.gaps?.length ?? 0) > 0) {
    const top = facts.gaps![0]!;
    p2.push(
      ...segments(t("operating.p2Gaps", { count: facts.gaps!.length, theme: top.theme }), {
        gaps: (label) => link(label, "/insights"),
      }),
    );
  }

  // Actions, ranked: broken → gaps → the question log. First one is primary.
  const actions: BriefAction[] = [];
  if (brokenJobs > 0) {
    const retryQueues = facts.queues?.retryQueues ?? [];
    const canRetry = facts.can.manageHealth && retryQueues.length > 0;
    actions.push({
      id: "retry-jobs",
      label: canRetry ? t("operating.actionRetry") : t("operating.actionSystemStatus"),
      primary: false,
      behavior: canRetry
        ? { type: "retryJobs", queues: retryQueues }
        : { type: "href", href: "/systemstatus" },
    });
  }
  if (weakCount > 0 || (facts.gaps?.length ?? 0) > 0) {
    actions.push({
      id: "cover-gaps",
      label: t("operating.actionCoverGaps"),
      primary: false,
      behavior: { type: "href", href: "/insights" },
    });
  }
  if ((q?.total ?? 0) > 0) {
    actions.push({
      id: "show-questions",
      label: t("operating.actionShowQuestions", { window }),
      primary: false,
      behavior: { type: "href", href: "/insights/queries" },
    });
  }
  if (actions.length > 0) actions[0] = { ...actions[0]!, primary: true };

  return {
    ...base,
    headline,
    paragraphs: p2.length > 0 ? [p1, p2] : [p1],
    actions,
  };
}

function questionsSection(facts: BriefFacts, i18n: BriefI18n): BriefSection {
  const top = facts.queries?.top ?? [];
  if (top.length === 0) return { kind: "none" };
  return {
    kind: "questions",
    heading: i18n.t("operating.questionsHeading"),
    rows: top.map((r) => ({
      text: r.text,
      count: r.count,
      weak: r.weak,
      href: `/insights/queries?q=${encodeURIComponent(r.text)}`,
    })),
  };
}

// ---------------------------------------------------------------------------
// Shared pieces
// ---------------------------------------------------------------------------

/**
 * "måndag 13 juli · 14:32" + "sedan du var här i fredags". The two are kept
 * apart so the view can uppercase the machine stamp (a label) without
 * uppercasing the gap clause (a sentence).
 */
function dateline(
  facts: BriefFacts,
  i18n: BriefI18n,
  gap: string,
  opts: { withTime?: boolean } = {},
): BriefModel["dateline"] {
  const parts = [i18n.formatDate(facts.now)];
  if (opts.withTime) parts.push(i18n.formatTime(facts.now));
  return { stamp: parts.join(" · "), gap };
}

function gapPhrase(facts: BriefFacts, i18n: BriefI18n): string {
  const { t } = i18n;
  const gap = datelineGap(facts.now, facts.prevVisitAt);
  switch (gap.kind) {
    case "firstVisit":
      return t("dateline.firstVisit");
    case "yesterday":
      return t("dateline.yesterday");
    case "weekday":
      return t(`dateline.weekday.${gap.weekday}`);
    case "date":
      return t("dateline.date", { date: i18n.formatDate(gap.at) });
  }
}

/** "i helgen" / "sedan i går" / "de senaste N dagarna" for body copy. */
function windowPhrase(facts: BriefFacts, i18n: BriefI18n): string {
  const { t } = i18n;
  const days = facts.queries?.windowDays ?? 1;
  if (days <= 1) return t("operating.windowDay");
  const gap = datelineGap(facts.now, facts.prevVisitAt);
  // Friday → Monday reads as "the weekend".
  if (gap.kind === "weekday" && gap.weekday === 5 && zonedIsMonday(facts.now)) {
    return t("operating.windowWeekend");
  }
  return t("operating.windowDays", { days });
}

function zonedIsMonday(now: Date): boolean {
  return (
    new Intl.DateTimeFormat("en-US", {
      timeZone: REPORTING_TIME_ZONE,
      weekday: "short",
    }).format(now) === "Mon"
  );
}

function listPhrase(items: string[], i18n: BriefI18n): string {
  if (items.length === 1) return items[0]!;
  return `${items.slice(0, -1).join(", ")} ${i18n.t("operating.listAnd")} ${items[items.length - 1]}`;
}

function footer(
  facts: BriefFacts,
  i18n: BriefI18n,
  opts: { statusLink: boolean },
): BriefModel["footer"] {
  const { t } = i18n;
  const dots: BriefModel["footer"]["dots"] = [];

  // The service dot speaks lifecycle, never queue health: attention means an
  // operator is needed, ongoing builds are named as ongoing, and "alla i
  // drift" is only claimed when every service actually is.
  if (facts.services !== null && facts.services.total > 0) {
    const c = facts.services.counts;
    const ongoing = c.draft + c.building + c.updating;
    dots.push({
      key: "services",
      tone: c.attention > 0 ? "warning" : "positive",
      label:
        c.attention > 0
          ? t("footer.servicesAttention", { count: c.attention })
          : ongoing > 0
            ? t("footer.servicesOngoing", { ready: c.ready, ongoing })
            : t("footer.servicesReady", { count: c.ready }),
    });
  }

  // System/processing health — the queue-derived indicator. It reports jobs,
  // not services, so it can never claim "alla tjänster aktiva".
  if (facts.queues !== null) {
    const broken = facts.queues.failed + (facts.providerFaults ?? 0);
    dots.push({
      key: "system",
      tone: broken > 0 ? "negative" : facts.queues.delayed > 0 ? "warning" : "positive",
      label: broken > 0 ? t("footer.systemIssues", { count: broken }) : t("footer.systemOk"),
    });
  }

  // Redaction always runs on stored text — a standing promise, not telemetry.
  dots.push({ key: "masking", tone: "positive", label: t("footer.maskingOn") });

  if (facts.cost !== null) {
    const top = facts.cost.totals[0];
    const amount = top
      ? i18n.formatCurrency(top.costTotal, top.currency)
      : i18n.formatCurrency(0, "SEK");
    const capTone =
      (facts.caps?.exceeded ?? 0) > 0
        ? "negative"
        : (facts.caps?.warning ?? 0) > 0
          ? "warning"
          : "positive";
    dots.push({
      key: "cost",
      tone: capTone,
      label: t("footer.cost", { month: i18n.formatMonth(facts.now), amount }),
    });
  }

  return {
    dots,
    statusHref: opts.statusLink && facts.queues !== null ? "/systemstatus" : null,
  };
}

// ---------------------------------------------------------------------------
// Segment helpers + the anatomy law
// ---------------------------------------------------------------------------

const text = (t: string): BriefSegment => ({ kind: "text", text: t });
const strong = (t: string): BriefSegment => ({ kind: "strong", text: t });
const link = (t: string, href: string): BriefSegment => ({ kind: "link", text: t, href });
const chip = (t: string, tone: "success" | "warning" | "brand"): BriefSegment => ({
  kind: "chip",
  text: t,
  tone,
});

type SegmentHandler = (inner: string) => BriefSegment;

/**
 * Parse a translated message with light square-bracket tags into segments.
 * `[strong]` is built in; other tags come from `handlers`. Unknown tags
 * degrade to plain text (a missing handler must never eat copy). No nesting.
 */
export function segments(
  message: string,
  handlers: Record<string, SegmentHandler>,
): BriefSegment[] {
  const out: BriefSegment[] = [];
  const re = /\[(\w+)\](.*?)\[\/\1\]/g;
  let last = 0;
  for (let m = re.exec(message); m !== null; m = re.exec(message)) {
    if (m.index > last) out.push(text(message.slice(last, m.index)));
    const [, tag, inner] = m as unknown as [string, string, string];
    if (tag === "strong") out.push(strong(inner));
    else if (handlers[tag]) out.push(handlers[tag](inner));
    else out.push(text(inner));
    last = m.index + m[0].length;
  }
  if (last < message.length) out.push(text(message.slice(last)));
  return out;
}

/**
 * The anatomy caps as code: ≤2 paragraphs, ≤3 actions, at most one primary.
 * Silently truncates in production (the page must never break over copy);
 * throws in dev/test so an overrunning builder fails loudly where it's cheap.
 */
export function clampModel(model: BriefModel): BriefModel {
  const overrun =
    model.paragraphs.length > MAX_PARAGRAPHS ||
    model.actions.length > MAX_ACTIONS ||
    model.actions.filter((a) => a.primary).length > 1;
  if (overrun && process.env.NODE_ENV !== "production") {
    throw new Error(
      `Brief anatomy overrun: ${model.paragraphs.length} paragraphs, ${model.actions.length} actions, ` +
        `${model.actions.filter((a) => a.primary).length} primaries`,
    );
  }
  let sawPrimary = false;
  const actions = model.actions.slice(0, MAX_ACTIONS).map((a) => {
    if (!a.primary) return a;
    if (sawPrimary) return { ...a, primary: false };
    sawPrimary = true;
    return a;
  });
  return {
    ...model,
    paragraphs: model.paragraphs.slice(0, MAX_PARAGRAPHS).filter((p) => p.length > 0),
    actions,
  };
}
