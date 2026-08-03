/**
 * Brief composition — the anatomy caps are code, not prompt requests.
 *   - calm day → zero actions (short brief is the feature)
 *   - never >2 paragraphs, >3 actions, or >1 primary; dev overrun throws
 *   - action priority: broken → gaps → question log; first action is primary
 *   - every link href originates from a fact object
 *   - mode 01 section marks step 1 next; wizard dropout gets "Skapa åtkomst →"
 */
import { describe, expect, it } from "vitest";
import { clampModel, composeBrief } from "@/lib/brief/compose";
import type { BriefFacts, BriefModel, BriefSegment } from "@/lib/brief/types";
import { chain, completeChain, facts, services, stubI18n } from "./helpers/brief-fixtures";

function compose(f: BriefFacts, mode: Parameters<typeof composeBrief>[1]) {
  return composeBrief(f, mode, stubI18n);
}

function links(model: BriefModel): string[] {
  const all: BriefSegment[] = [...model.headline, ...model.paragraphs.flat()];
  return all.filter((s) => s.kind === "link").map((s) => (s.kind === "link" ? s.href : ""));
}

const operatingFacts = (over: Partial<BriefFacts> = {}) =>
  facts({
    chain: completeChain(),
    trackingEnabled: true,
    space: { slug: "sundsvall", name: "Information om Sundsvall", createdAt: new Date() },
    lastSuccess: { title: "E-tjänster Sundsvall", href: "/crawls/abc", at: new Date() },
    queries: {
      windowDays: 3,
      total: 41,
      weak: [
        { id: "q1", text: "sommarlovsaktiviteter för barn", kinds: ["zero_hit"] },
        { id: "q2", text: "felanmälan gatubelysning", kinds: ["low_score"] },
        { id: "q3", text: "avgift borgerlig vigsel", kinds: ["low_score"] },
      ],
      top: [
        { text: "öppettider bibliotek", count: 12, weak: false },
        { text: "sommarlovsaktiviteter för barn", count: 6, weak: true },
      ],
    },
    gaps: [
      { id: "g1", theme: "sommarlov", suggestedAction: "sundsvall.se/uppleva", queryCount: 6 },
    ],
    queues: { failed: 2, delayed: 7, retryQueues: ["crawl"], affected: ["bygglov"] },
    ...over,
  });

describe("composeBrief — anatomy caps", () => {
  it("calm day yields zero actions and a single short paragraph", () => {
    const model = compose(
      facts({
        chain: completeChain(),
        trackingEnabled: true,
        queries: { windowDays: 1, total: 38, weak: [], top: [] },
      }),
      { kind: "operating", calm: true },
    );
    expect(model.actions).toHaveLength(0);
    expect(model.paragraphs).toHaveLength(1);
    expect(model.headline[0]).toMatchObject({ kind: "text" });
  });

  it("a fully loaded operating day never exceeds the caps", () => {
    const model = compose(operatingFacts(), { kind: "operating", calm: false });
    expect(model.paragraphs.length).toBeLessThanOrEqual(2);
    expect(model.actions.length).toBeLessThanOrEqual(3);
    expect(model.actions.filter((a) => a.primary)).toHaveLength(1);
  });

  it("zero questions never lead the headline — broken jobs get their own conclusion", () => {
    const model = compose(
      operatingFacts({
        queries: { windowDays: 1, total: 0, weak: [], top: [] },
        gaps: [],
      }),
      { kind: "operating", calm: false },
    );
    const headlineText = model.headline.map((s) => s.text).join("");
    expect(headlineText).toContain("operating.headlineBrokenNoQuestions");
    // No question-log link in the headline — there are no questions to show.
    expect(model.headline.some((s) => s.kind === "link")).toBe(false);
  });

  it("clampModel throws on overrun outside production", () => {
    const model = compose(operatingFacts(), { kind: "operating", calm: false });
    expect(() => clampModel({ ...model, paragraphs: [...model.paragraphs, [], []] })).toThrow(
      /anatomy overrun/,
    );
    expect(() =>
      clampModel({ ...model, actions: model.actions.map((a) => ({ ...a, primary: true })) }),
    ).toThrow(/anatomy overrun/);
  });
});

describe("composeBrief — action ranking", () => {
  it("broken jobs outrank gaps outrank the question log; first is primary", () => {
    const model = compose(operatingFacts(), { kind: "operating", calm: false });
    expect(model.actions.map((a) => a.id)).toEqual(["retry-jobs", "cover-gaps", "show-questions"]);
    expect(model.actions[0]).toMatchObject({ primary: true, behavior: { type: "retryJobs" } });
  });

  it("without broken jobs the gap action is primary", () => {
    const model = compose(
      operatingFacts({ queues: { failed: 0, delayed: 0, retryQueues: [], affected: [] } }),
      { kind: "operating", calm: false },
    );
    expect(model.actions[0]).toMatchObject({ id: "cover-gaps", primary: true });
  });

  it("without manage Health the retry button becomes a systemstatus link", () => {
    const model = compose(
      operatingFacts({
        can: { manageHealth: false, manageApiKey: true, manageSettings: true },
      }),
      { kind: "operating", calm: false },
    );
    expect(model.actions[0]).toMatchObject({
      primary: true,
      behavior: { type: "href", href: "/systemstatus" },
    });
  });

  it("non-admin in mode 03 loses the tracking button — pii stays, zero primaries", () => {
    const model = compose(
      facts({
        chain: completeChain(),
        can: { manageHealth: true, manageApiKey: true, manageSettings: false },
      }),
      { kind: "untracked" },
    );
    expect(model.actions.map((a) => a.id)).toEqual(["pii"]);
    expect(model.actions.filter((a) => a.primary)).toHaveLength(0);
  });

  it("degraded ability: null queues → no retry action, no services dot", () => {
    const model = compose(operatingFacts({ queues: null, cost: null }), {
      kind: "operating",
      calm: false,
    });
    expect(model.actions.find((a) => a.id === "retry-jobs")).toBeUndefined();
    expect(model.footer.dots.map((d) => d.key)).toEqual(["masking"]);
    expect(model.footer.statusHref).toBeNull();
  });
});

describe("composeBrief — service footer + calm ongoing copy", () => {
  it("footer: lifecycle-driven service dot + queue-driven system dot, in order", () => {
    const model = compose(operatingFacts({ services: services({ ready: 2, building: 1 }) }), {
      kind: "operating",
      calm: false,
    });
    expect(model.footer.dots.map((d) => d.key)).toEqual(["services", "system", "masking", "cost"]);
    // Ongoing builds are named as ongoing — never "alla i drift".
    expect(model.footer.dots[0]).toMatchObject({
      tone: "positive",
      label: "footer.servicesOngoing",
    });
    // Failed jobs land on the SYSTEM dot: it reports processing, not services.
    expect(model.footer.dots[1]).toMatchObject({ tone: "negative", label: "footer.systemIssues" });
  });

  it("attention flips the service dot to warning; all-ready claims i drift", () => {
    const warn = compose(operatingFacts({ services: services({ attention: 1, ready: 3 }) }), {
      kind: "operating",
      calm: false,
    });
    expect(warn.footer.dots[0]).toMatchObject({
      tone: "warning",
      label: "footer.servicesAttention",
    });
    const ready = compose(operatingFacts({ services: services({ ready: 3 }) }), {
      kind: "operating",
      calm: false,
    });
    expect(ready.footer.dots[0]).toMatchObject({
      tone: "positive",
      label: "footer.servicesReady",
    });
  });

  it("no service dot when the facet is hidden or the instance has no services", () => {
    const hidden = compose(operatingFacts(), { kind: "operating", calm: false });
    expect(hidden.footer.dots.map((d) => d.key)).toEqual(["system", "masking", "cost"]);
    const zero = compose(operatingFacts({ services: services() }), {
      kind: "operating",
      calm: false,
    });
    expect(zero.footer.dots.map((d) => d.key)).toEqual(["system", "masking", "cost"]);
  });

  it("calm day with ongoing builds says ongoing — never 'allt i synk'", () => {
    const model = compose(
      facts({
        chain: completeChain(),
        trackingEnabled: true,
        services: services({ building: 2, ready: 1 }),
        queries: { windowDays: 1, total: 12, weak: [], top: [] },
      }),
      { kind: "operating", calm: true },
    );
    expect((model.headline[0] as { text: string }).text).toBe("operating.headlineCalmOngoing");
    expect(model.paragraphs[0]!.map((s) => s.text).join("")).toContain("operating.pCalmOngoing");
    expect(model.actions).toHaveLength(0);
  });
});

describe("composeBrief — links come from fact objects only", () => {
  it("every href in a loaded brief is a known object route", () => {
    const model = compose(operatingFacts(), { kind: "operating", calm: false });
    const allowed = [
      "/insights",
      "/insights/queries",
      "/crawls/abc",
      "/costs",
      "/collections/sundsvall",
    ];
    for (const href of links(model)) {
      expect(
        allowed.some((a) => href === a || href.startsWith("/insights/queries?q=")),
        `unexpected href ${href}`,
      ).toBe(true);
    }
    expect(links(model).length).toBeGreaterThan(0);
  });

  it("weak-query links carry the encoded query text", () => {
    const model = compose(operatingFacts(), { kind: "operating", calm: false });
    const weakLinks = links(model).filter((h) => h.startsWith("/insights/queries?q="));
    expect(weakLinks).toContain(
      `/insights/queries?q=${encodeURIComponent("sommarlovsaktiviteter för barn")}`,
    );
  });
});

describe("composeBrief — mode sections", () => {
  it("mode 01: the empty brief leads only with the service builder", () => {
    const model = compose(facts(), { kind: "empty" });
    // No chain pedagogy in the getting-started brief — the builder owns the journey.
    expect(model.section).toEqual({ kind: "none" });
    expect(model.actions.map((a) => a.id)).toEqual(["build"]);
    expect(model.actions[0]!.behavior).toEqual({ type: "href", href: "/services/new" });
  });

  it("wizard dropout lands in chainSteps with 'Skapa åtkomst →'", () => {
    const f = facts({
      chain: chain({
        sources: { count: 1, attention: 0, running: 0 },
        spaces: { count: 1, indexing: 0 },
        firstBroken: "deliveries",
      }),
      space: { slug: "sundsvall", name: "Information om Sundsvall", createdAt: new Date() },
    });
    const model = compose(f, { kind: "building", receipt: false });
    expect(model.section.kind).toBe("chainSteps");
    if (model.section.kind !== "chainSteps") return;
    const access = model.section.steps.find((s) => s.key === "access")!;
    expect(access.state).toBe("missing");
    expect(access.action).toMatchObject({ href: "/api-keys?new=1" });
  });

  it("a single ongoing service collapses mode 02's prose and owns its links", () => {
    const f = facts({
      chain: chain({
        sources: { count: 1, attention: 0, running: 0 },
        spaces: { count: 1, indexing: 0 },
        firstBroken: "deliveries",
      }),
      space: { slug: "sundsvall", name: "Information om Sundsvall", createdAt: new Date() },
      services: services(
        { draft: 1 },
        { name: "Kolada assistent", href: "/services/kolada-assistent/setup" },
      ),
    });
    const model = compose(f, { kind: "building", receipt: false });

    // The ledger row above already states the fact — the brief keeps one
    // headline and drops the paragraphs and the competing CTAs.
    expect(model.paragraphs).toEqual([]);
    expect(model.actions).toEqual([]);
    // …and it names the SERVICE, linked to the service, not the kunskapsyta.
    expect(links(model)).toEqual(["/services/kolada-assistent/setup"]);

    // The chain's åtkomst step routes into the service that owns the channel
    // rather than minting a grant outside the aggregate.
    expect(model.section.kind).toBe("chainSteps");
    if (model.section.kind !== "chainSteps") return;
    expect(model.section.steps.find((s) => s.key === "access")!.action).toMatchObject({
      href: "/services/kolada-assistent/setup",
    });
  });

  it("mode 02's dateline reports the visit gap, never the space's age", () => {
    const f = facts({
      chain: chain({
        sources: { count: 1, attention: 0, running: 0 },
        spaces: { count: 1, indexing: 0 },
        firstBroken: "deliveries",
      }),
      space: {
        slug: "sundsvall",
        name: "Information om Sundsvall",
        createdAt: new Date("2026-06-01"),
      },
    });
    const model = compose(f, { kind: "building", receipt: false });
    expect(model.dateline.gap).not.toContain("spaceCreated");
  });

  it("receipt flips the building headline to the test-question receipt", () => {
    const f = facts({
      chain: completeChain(),
      toolLabel: "Eneo",
      indexing: {
        active: true,
        pagesDone: 137,
        pagesTotal: 210,
        sourceTitle: "E-tjänster",
        sourceHref: null,
      },
      space: { slug: "sundsvall", name: "Information om Sundsvall", createdAt: new Date() },
    });
    const model = compose(f, { kind: "building", receipt: true });
    expect(model.headline[0]).toMatchObject({ kind: "text" });
    expect((model.headline[0] as { text: string }).text).toContain("building.headlineReceipt");
  });

  it("mode 03: ghost preview section + tracking actions", () => {
    const model = compose(facts({ chain: completeChain(), toolLabel: "Eneo" }), {
      kind: "untracked",
    });
    expect(model.section).toEqual({ kind: "ghostPreview" });
    expect(model.actions.map((a) => a.id)).toEqual(["enable-tracking", "pii"]);
    expect(model.actions[0]!.primary).toBe(true);
  });

  it("mode 04: questions section rows link into the query log, weak flagged", () => {
    const model = compose(operatingFacts(), { kind: "operating", calm: false });
    expect(model.section.kind).toBe("questions");
    if (model.section.kind !== "questions") return;
    expect(model.section.rows[0]).toMatchObject({ text: "öppettider bibliotek", weak: false });
    expect(model.section.rows[1]!.weak).toBe(true);
    expect(model.section.rows[0]!.href).toBe(
      `/insights/queries?q=${encodeURIComponent("öppettider bibliotek")}`,
    );
  });
});
