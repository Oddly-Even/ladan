/**
 * Fixture builders for the Morgonbrief unit tests. `facts()` yields an empty
 * instance; overrides layer each life phase on top so a test states only what
 * it cares about.
 */
import type { BriefFacts, BriefI18n } from "@/lib/brief/types";
import type { InstanceChainState } from "@/lib/chain/chain-state";

export function chain(over: Partial<InstanceChainState> = {}): InstanceChainState {
  return {
    sources: { count: 0, attention: 0, running: 0 },
    spaces: { count: 0, indexing: 0 },
    deliveries: { total: 0, waiting: 0, active: 0, outOfSync: 0 },
    tools: { connections: 0, chatEndpoints: 0, boundConnections: 0 },
    firstBroken: "sources",
    ...over,
  };
}

export function facts(over: Partial<BriefFacts> = {}): BriefFacts {
  return {
    can: { manageHealth: true, manageApiKey: true, manageSettings: true },
    day: "2026-07-13",
    now: new Date("2026-07-13T08:00:00Z"), // a Monday
    prevVisitAt: null,
    trackingEnabled: false,
    chain: chain(),
    space: null,
    indexing: null,
    lastSuccess: null,
    sourceFailures: 0,
    toolLabel: null,
    services: null,
    queues: { failed: 0, delayed: 0, retryQueues: [], affected: [] },
    providerFaults: 0,
    caps: { exceeded: 0, warning: 0 },
    cost: { totals: [] },
    queries: { windowDays: 1, total: 0, weak: [], top: [] },
    gaps: [],
    ...over,
  };
}

/** Aggregate service lifecycle facts — total derived from the counts. */
export function services(
  over: Partial<NonNullable<BriefFacts["services"]>["counts"]> = {},
  soleOngoing: NonNullable<BriefFacts["services"]>["soleOngoing"] = null,
): NonNullable<BriefFacts["services"]> {
  const counts = { draft: 0, building: 0, updating: 0, ready: 0, attention: 0, ...over };
  return {
    total: counts.draft + counts.building + counts.updating + counts.ready + counts.attention,
    counts,
    soleOngoing,
  };
}

/** Chain complete: source + space + active delivery. */
export function completeChain(over: Partial<InstanceChainState> = {}): InstanceChainState {
  return chain({
    sources: { count: 1, attention: 0, running: 0 },
    spaces: { count: 1, indexing: 0 },
    deliveries: { total: 1, waiting: 0, active: 1, outOfSync: 0 },
    tools: { connections: 1, chatEndpoints: 0, boundConnections: 1 },
    firstBroken: null,
    ...over,
  });
}

/**
 * Tagged templates for the keys `composeBrief` parses with `segments()` —
 * mirrors the real catalogs' message shapes so tests run the actual
 * tag-parsing path. Everything else echoes its key.
 */
const TAGGED_TEMPLATES: Record<string, string> = {
  "empty.p1": "intro [strong]kunskapsytor[/strong] rest",
  "empty.p2": "det tar [strong]under tio minuter[/strong] normalt",
  "building.headline": "[space]{space}[/space] byggs just nu",
  "building.headlineService": "[service]{service}[/service] byggs just nu",
  "building.p1": "källan [source]{source}[/source] indexeras [progress][/progress] nu",
  "building.p1Ready": "ytan [space]{space}[/space] är redo",
  "building.p2": "sista länken: en [access]åtkomst[/access] saknas",
  "building.p2Tools": "koppla ett [tools]verktyg[/tools]",
  "building.p2Receipt": "[access]åtkomsten[/access] är på plats ({tool})",
  "building.p2ReceiptNoTool": "[access]åtkomsten[/access] är på plats",
  "untracked.p1": "[source]{source}[/source] indexerades {time} [receipt][/receipt] i synk",
  "operating.headlineWeak": "svarade på [q]{count} frågor[/q] {window} — {weak} svaga",
  "operating.headlineBroken": "[q]{count} frågor[/q] {window} — {jobs} jobb sena",
  "operating.headlineSteady": "[q]{count} frågor[/q] {window}",
  "operating.p1Broken":
    "[source]{source}[/source] [receipt][/receipt] men [jobs]{jobs} jobb fördröjda[/jobs] — {affected} ligger efter",
  "operating.p1Faults": "[faults]{count} leverantörsfel[/faults] stör indexeringen",
  "operating.p1Caps": "ett [caps]kostnadstak[/caps] är nått",
  "operating.p1Steady": "[source]{source}[/source] uppdaterad {time} [receipt][/receipt]",
  "operating.p2Gaps": "[gaps]{count} öppna luckor[/gaps] — {theme} störst",
};

function interpolate(template: string, values?: Record<string, string | number | Date>): string {
  if (!values) return template;
  return template.replace(/\{(\w+)\}/g, (_, name: string) =>
    name in values ? String(values[name]) : `{${name}}`,
  );
}

export const stubI18n: BriefI18n = {
  t: (key, values) => interpolate(TAGGED_TEMPLATES[key] ?? key, values),
  formatDate: (d) => d.toISOString().slice(0, 10),
  formatTime: (d) => d.toISOString().slice(11, 16),
  formatRelative: () => "rel",
  formatMonth: () => "juli",
  formatCurrency: (amount, currency) => `${amount} ${currency}`,
};
