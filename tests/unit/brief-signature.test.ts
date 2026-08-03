/**
 * Facts signature — stable for a quiet day (~1 LLM call/day), changed by any
 * sentence-bearing fact, indifferent to volatile telemetry.
 */
import { describe, expect, it } from "vitest";
import { briefFactsSignature } from "@/lib/brief/signature";
import { completeChain, facts } from "./helpers/brief-fixtures";

const base = () =>
  facts({
    chain: completeChain(),
    trackingEnabled: true,
    space: { slug: "sundsvall", name: "Information om Sundsvall", createdAt: new Date() },
    queries: {
      windowDays: 3,
      total: 41,
      weak: [{ id: "q1", text: "sommarlov", kinds: ["zero_hit"] }],
      top: [{ text: "öppettider", count: 12, weak: false }],
    },
    queues: { failed: 2, delayed: 7, retryQueues: ["crawl"], affected: ["bygglov"] },
  });

describe("briefFactsSignature", () => {
  it("is deterministic for identical facts", () => {
    expect(briefFactsSignature(base())).toBe(briefFactsSignature(base()));
  });

  it("ignores volatile fields: indexing progress, cost, timestamps, top list", () => {
    const a = base();
    const b = base();
    b.indexing = {
      active: true,
      pagesDone: 999,
      pagesTotal: null,
      sourceTitle: "x",
      sourceHref: null,
    };
    b.cost = { totals: [{ currency: "SEK", costTotal: 123 }] };
    b.now = new Date("2026-07-13T23:59:00Z");
    b.lastSuccess = { title: "annan källa", href: null, at: new Date() };
    b.queries = { ...b.queries!, top: [{ text: "annat", count: 1, weak: true }] };
    expect(briefFactsSignature(b)).toBe(briefFactsSignature(a));
  });

  it("changes when a weak query, job count, or gap changes", () => {
    const a = briefFactsSignature(base());

    const weak = base();
    weak.queries = {
      ...weak.queries!,
      weak: [{ id: "q2", text: "annan fråga", kinds: ["low_score"] }],
    };
    expect(briefFactsSignature(weak)).not.toBe(a);

    const jobs = base();
    jobs.queues = { ...jobs.queues!, delayed: 0 };
    expect(briefFactsSignature(jobs)).not.toBe(a);

    const gaps = base();
    gaps.gaps = [{ id: "g9", theme: "vigsel", suggestedAction: null, queryCount: 2 }];
    expect(briefFactsSignature(gaps)).not.toBe(a);

    const day = base();
    day.day = "2026-07-14";
    expect(briefFactsSignature(day)).not.toBe(a);
  });

  it("changes when the service lifecycle counts change", () => {
    const a = briefFactsSignature(base());
    const svc = base();
    svc.services = {
      total: 3,
      counts: { draft: 0, building: 0, updating: 0, ready: 2, attention: 1 },
      soleOngoing: null,
    };
    expect(briefFactsSignature(svc)).not.toBe(a);
  });
});
