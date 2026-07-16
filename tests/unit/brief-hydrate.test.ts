/**
 * Enrichment hydration — the anti-hallucination gate. LLM output is only
 * trusted after every ref re-resolves against the facts snapshot and every
 * digit-bearing claim is backed by a fact. Anything else → null (the
 * templated brief stands).
 */
import { describe, expect, it } from "vitest";
import { buildBriefRefs, hydrateBriefEnrichment } from "@/lib/brief/enrich";
import type { BriefFactsSnapshot } from "@/lib/brief/signature";

const snapshot = (over: Partial<BriefFactsSnapshot> = {}): BriefFactsSnapshot => ({
  day: "2026-07-13",
  spaceSlug: "sundsvall",
  spaceName: "Information om Sundsvall",
  queuesFailed: 2,
  queuesDelayed: 7,
  affected: ["bygglov"],
  providerFaults: 0,
  capsExceeded: 0,
  queryWindowDays: 3,
  queryTotal: 41,
  weakQueries: [{ id: "q1", text: "sommarlovsaktiviteter för barn" }],
  gaps: [{ id: "g1", theme: "sommarlov", suggestedAction: "sundsvall.se/uppleva" }],
  serviceCounts: { draft: 0, building: 0, updating: 0, ready: 0, attention: 0 },
  ...over,
});

describe("hydrateBriefEnrichment", () => {
  it("resolves refs into links whose hrefs come from the refs map only", () => {
    const out = hydrateBriefEnrichment(
      {
        headline: [
          { text: "Kunskapen svarade på " },
          { ref: "queries:total" },
          { text: " frågor i helgen." },
        ],
      },
      snapshot(),
    );
    expect(out).not.toBeNull();
    expect(out!.headline[1]).toEqual({
      kind: "link",
      text: "41",
      href: "/insights/queries",
    });
  });

  it("drops unknown refs instead of inventing them", () => {
    const out = hydrateBriefEnrichment(
      { headline: [{ text: "Läget är gott." }, { ref: "space:paastridd-yta" }] },
      snapshot(),
    );
    expect(out).not.toBeNull();
    expect(out!.headline).toHaveLength(1);
  });

  it("a headline that survives with zero segments fails hydration", () => {
    const out = hydrateBriefEnrichment({ headline: [{ ref: "gap:finns-inte" }] }, snapshot());
    expect(out).toBeNull();
  });

  it("invented numbers fail hydration — in headline and in leads", () => {
    expect(
      hydrateBriefEnrichment({ headline: [{ text: "Vi fick 999 frågor i går." }] }, snapshot()),
    ).toBeNull();
    expect(
      hydrateBriefEnrichment(
        { headline: [{ text: "Allt väl." }], p1Lead: "Hela 123 jobb väntar." },
        snapshot(),
      ),
    ).toBeNull();
  });

  it("numbers present in the facts pass — including the failed+delayed sum", () => {
    const out = hydrateBriefEnrichment(
      { headline: [{ text: "9 jobb är fördröjda men 41 frågor fick svar." }] },
      snapshot(),
    );
    expect(out).not.toBeNull();
  });

  it("weak-query refs carry the encoded insights link", () => {
    const refs = buildBriefRefs(snapshot());
    expect(refs.get("q:q1")).toEqual({
      label: "”sommarlovsaktiviteter för barn”",
      href: `/insights/queries?q=${encodeURIComponent("sommarlovsaktiviteter för barn")}`,
    });
  });
});
