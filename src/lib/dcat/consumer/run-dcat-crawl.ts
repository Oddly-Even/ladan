/**
 * Streaming runner for `crawl_type = 'dcat'` sources — Ladan-local (not
 * kravla), but conforming to kravla's `CrawlRunnerInput → CrawlOutcome`
 * contract so `processCrawlRun`'s machinery (per-page outcome log, resume,
 * cancel, embedding, linked-file ingest, prune) applies unchanged.
 *
 * Two stream kinds, auto-detected on first run and cached in `dcat_state`:
 *
 *  - **snapshot** — a DCAT-AP(-SE) catalog document (RDF/XML or Turtle).
 *    Conditional GET against the stored ETag/Last-Modified; 304 → empty
 *    outcome (the caller must NOT prune on that run). Otherwise the graph is
 *    partitioned into entities and every dcat:Dataset is emitted via
 *    `onPage` — unchanged datasets short-circuit downstream on contentHash.
 *
 *  - **dcat-ap-feed** — a DCAT-AP Feeds LDES stream. Walks tree:view /
 *    tree:relation pages, keeps the newest activity per as:object newer than
 *    the stored cursor, upserts payload graphs via `onPage` and applies
 *    as:Delete tombstones via `onDelete`. Members without as:published are
 *    processed but never advance the cursor (contentHash makes replay a
 *    no-op).
 *
 * Third-party versioned-object LDES streams (`ldes:versionOfPath` other than
 * as:object) are detected but not consumed in v1 — the run fails with a
 * clear message.
 */
import type { CrawlOutcome, CrawlRunnerInput } from "@oddly-even/kravla";
import type { Quad } from "n3";
import { NS } from "../rdf/namespaces";
import { detectFormat, parseRdf } from "../rdf/parse";
import { toDefaultGraph, toNTriples } from "../rdf/hash";
import { partition, type Entity } from "../rdf/partition";
import { renderDatasetPage } from "./render";
import { EMPTY_DCAT_STATE, type DcatState, type DcatStreamKind } from "./types";

const AS = NS.as;
const A = NS.rdf + "type";

const DATASET_TYPES = new Set([
  NS.dcat + "Dataset",
  NS.dcat + "DatasetSeries",
  // Standalone API descriptions (dataportal.se "data & API:er"): rendered like
  // datasets, with endpointURL/endpointDescription instead of distributions.
  NS.dcat + "DataService",
]);
/** Standalone non-dataset entities cached for label resolution. */
const AUX_TYPES = new Set([
  NS.foaf + "Agent",
  NS.foaf + "Organization",
  NS.foaf + "Person",
  NS.vcard + "Kind",
  NS.vcard + "Organization",
  NS.vcard + "Individual",
  NS.dcterms + "LicenseDocument",
]);

const EMPTY_OUTCOME: CrawlOutcome = {
  okCount: 0,
  unchangedCount: 0,
  failedCount: 0,
  skippedCount: 0,
  skippedByContentType: 0,
  robots: null,
};

export type DcatRunInfo = {
  mode: "snapshot" | "feed";
  /** Snapshot answered 304 — page-level state is untouched; never prune. */
  notModified: boolean;
};

export type DcatRunnerInput = Omit<CrawlRunnerInput, "crawlType"> & {
  dcatState: DcatState | null;
  /** Cleartext bearer for protected catalogs/feeds; wins over `httpAuth`. */
  bearerToken?: string | null;
  /** Apply an as:Delete tombstone: remove the entity + its distribution files. */
  onDelete?: (entityIri: string) => Promise<void>;
  /** Persist updated sync state (called once per run, before returning). */
  onDcatState?: (state: DcatState) => Promise<void>;
};

export type DcatRunOutcome = CrawlOutcome & { dcat: DcatRunInfo };

function authHeaders(input: DcatRunnerInput): Record<string, string> {
  if (input.bearerToken) return { authorization: `Bearer ${input.bearerToken}` };
  if (input.httpAuth) {
    const basic = Buffer.from(`${input.httpAuth.user}:${input.httpAuth.password}`).toString(
      "base64",
    );
    return { authorization: `Basic ${basic}` };
  }
  return {};
}

function detectKindFromQuads(quads: Quad[]): DcatStreamKind {
  const versionOfPath = quads.find((q) => q.predicate.value === NS.ldes + "versionOfPath")?.object
    .value;
  if (versionOfPath === AS + "object") return "dcat-ap-feed";
  if (versionOfPath) return "versioned-ldes";
  return "snapshot";
}

export async function runDcatCrawl(input: DcatRunnerInput): Promise<DcatRunOutcome> {
  const prev = input.dcatState ?? EMPTY_DCAT_STATE;
  const state: DcatState = { ...prev, auxEntities: { ...(prev.auxEntities ?? {}) } };
  const headers = authHeaders(input);
  const log = input.logger?.child?.({ component: "dcat-runner", seedUrl: input.seedUrl });

  const fail = async (message: string): Promise<never> => {
    state.lastError = { at: new Date().toISOString(), message };
    await input.onDcatState?.(state);
    throw new Error(message);
  };

  if (input.signal?.aborted) {
    return {
      ...EMPTY_OUTCOME,
      dcat: { mode: prev.streamKind === "dcat-ap-feed" ? "feed" : "snapshot", notModified: true },
    };
  }

  // First fetch doubles as detection: a snapshot run needs the document
  // anyway, and a feed declares ldes:versionOfPath on page 0.
  const knownSnapshot = state.streamKind === "snapshot";
  const res = await fetch(input.seedUrl, {
    headers: {
      accept:
        "application/trig, application/rdf+xml;q=0.9, text/turtle;q=0.9, application/ld+json;q=0.5",
      ...(knownSnapshot && state.etag ? { "if-none-match": state.etag } : {}),
      ...(knownSnapshot && state.lastModified ? { "if-modified-since": state.lastModified } : {}),
      ...headers,
    },
    redirect: "follow",
    signal: input.signal,
  });

  if (res.status === 304) {
    log?.info?.("dcat catalog unchanged (304)");
    state.lastSuccessAt = new Date().toISOString();
    state.lastError = null;
    await input.onDcatState?.(state);
    return { ...EMPTY_OUTCOME, dcat: { mode: "snapshot", notModified: true } };
  }
  if (!res.ok) return fail(`HTTP ${res.status} fetching ${input.seedUrl}`);

  const contentType = res.headers.get("content-type") ?? undefined;
  if (contentType?.includes("ld+json")) {
    return fail(
      "JSON-LD responses are not supported yet — the source must serve TriG, Turtle, or RDF/XML",
    );
  }
  const content = await res.text();
  const quads = await parseRdf(
    content,
    detectFormat({ contentType, path: input.seedUrl, content }),
    input.seedUrl,
  );

  const kind = state.streamKind ?? detectKindFromQuads(quads);
  state.streamKind = kind;
  if (kind === "versioned-ldes") {
    return fail(
      "third-party versioned-object LDES streams are not supported yet (only DCAT-AP Feeds and catalog snapshots)",
    );
  }

  const outcome =
    kind === "dcat-ap-feed"
      ? await runFeed(input, state, quads, log)
      : await runSnapshot(input, state, quads, {
          etag: res.headers.get("etag"),
          lastModified: res.headers.get("last-modified"),
        });

  state.lastSuccessAt = new Date().toISOString();
  state.lastError = null;
  await input.onDcatState?.(state);
  return outcome;
}

// ---------------------------------------------------------------------------
// Snapshot mode
// ---------------------------------------------------------------------------

async function runSnapshot(
  input: DcatRunnerInput,
  state: DcatState,
  quads: Quad[],
  cache: { etag: string | null; lastModified: string | null },
): Promise<DcatRunOutcome> {
  const entities = partition(toDefaultGraph(quads));
  const byIri = new Map<string, Entity>(entities.map((e) => [e.uri, e]));
  const resolve = (iri: string) => byIri.get(iri)?.quads ?? null;

  for (const e of entities) {
    if (e.types.some((t) => AUX_TYPES.has(t))) {
      state.auxEntities = { ...(state.auxEntities ?? {}), [e.uri]: toNTriples(e.quads) };
    }
  }

  let okCount = 0;
  let distributionCount = 0;
  const datasets = entities.filter((e) => e.types.some((t) => DATASET_TYPES.has(t)));
  for (const e of datasets) {
    if (input.signal?.aborted) break;
    if (input.skipUrls?.has(e.uri)) continue;
    const rendered = renderDatasetPage(e, resolve);
    distributionCount += rendered.distributions.length;
    await input.onPage?.(rendered.page);
    okCount += 1;
  }

  state.etag = cache.etag;
  state.lastModified = cache.lastModified;
  state.counts = { datasets: datasets.length, distributions: distributionCount };
  return { ...EMPTY_OUTCOME, okCount, dcat: { mode: "snapshot", notModified: false } };
}

// ---------------------------------------------------------------------------
// Feed mode (DCAT-AP Feeds; ported from the standards-sync PoC client)
// ---------------------------------------------------------------------------

const ACTIVITY_OPS: Record<string, "upsert" | "delete"> = {
  [AS + "Create"]: "upsert",
  [AS + "Update"]: "upsert",
  [AS + "Delete"]: "delete",
};

type FeedMember = {
  iri: string;
  op: "upsert" | "delete";
  object: string | null;
  published: string | null;
  payload: Quad[];
};

function collectMembers(quads: Quad[], members: Map<string, FeedMember>): string[] {
  // Default-graph statements about each subject (activity metadata lives there).
  const meta = new Map<string, Quad[]>();
  const byGraph = new Map<string, Quad[]>();
  for (const q of quads) {
    if (q.graph.termType === "DefaultGraph") {
      if (q.subject.termType === "NamedNode") {
        let l = meta.get(q.subject.value);
        if (!l) meta.set(q.subject.value, (l = []));
        l.push(q);
      }
    } else {
      let l = byGraph.get(q.graph.value);
      if (!l) byGraph.set(q.graph.value, (l = []));
      l.push(q);
    }
  }

  for (const q of quads) {
    if (q.predicate.value !== NS.tree + "member") continue;
    const m = q.object.value;
    if (members.has(m)) continue;
    const mq = meta.get(m) ?? [];
    const typeIri = mq.find((x) => x.predicate.value === A)?.object.value;
    // Spec fallback: treat untyped members as upserts.
    const op = typeIri ? ACTIVITY_OPS[typeIri] : "upsert";
    if (!op) continue;
    members.set(m, {
      iri: m,
      op,
      object: mq.find((x) => x.predicate.value === AS + "object")?.object.value ?? null,
      published: mq.find((x) => x.predicate.value === AS + "published")?.object.value ?? null,
      payload: toDefaultGraph(byGraph.get(m) ?? []),
    });
  }

  const next: string[] = [];
  for (const q of quads) {
    if (q.predicate.value === NS.tree + "view") next.push(q.object.value);
    if (q.predicate.value === NS.tree + "relation") {
      const rel = quads.filter((x) => x.subject.equals(q.object));
      const nodeIri = rel.find((x) => x.predicate.value === NS.tree + "node")?.object.value;
      if (nodeIri) next.push(nodeIri);
    }
  }
  return next;
}

async function runFeed(
  input: DcatRunnerInput,
  state: DcatState,
  firstPageQuads: Quad[],
  log: ReturnType<NonNullable<CrawlRunnerInput["logger"]>["child"]> | undefined,
): Promise<DcatRunOutcome> {
  const headers = authHeaders(input);
  const members = new Map<string, FeedMember>();
  const visited = new Set<string>([input.seedUrl.split("#")[0]!]);

  const queue = collectMembers(firstPageQuads, members);
  while (queue.length > 0) {
    if (input.signal?.aborted) break;
    const pageUrl = queue.shift()!.split("#")[0]!;
    if (visited.has(pageUrl)) continue;
    visited.add(pageUrl);
    const res = await fetch(pageUrl, {
      headers: { accept: "application/trig, text/turtle;q=0.8", ...headers },
      redirect: "follow",
      signal: input.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} fetching feed page ${pageUrl}`);
    const content = await res.text();
    if (res.headers.get("content-type")?.includes("ld+json")) {
      throw new Error(
        "JSON-LD feed pages are not supported yet — request TriG via content negotiation",
      );
    }
    const quads = await parseRdf(
      content,
      detectFormat({
        contentType: res.headers.get("content-type") ?? undefined,
        path: pageUrl,
        content,
      }),
      pageUrl,
    );
    queue.push(...collectMembers(quads, members));
  }

  // Latest activity per entity; respect the cursor when a timestamp exists.
  const cursor = state.feedCursor;
  const newest = new Map<string, FeedMember>();
  for (const m of members.values()) {
    if (!m.object) continue;
    if (cursor && m.published && m.published <= cursor) continue;
    const prevMember = newest.get(m.object);
    if (!prevMember || (m.published ?? "") > (prevMember.published ?? "")) newest.set(m.object, m);
  }

  let okCount = 0;
  let deleted = 0;
  let distributionCount = 0;
  let maxTs = cursor ?? "";
  for (const [entityIri, m] of newest) {
    if (input.signal?.aborted) break;
    if (m.published && m.published > maxTs) maxTs = m.published;
    if (m.op === "delete") {
      await input.onDelete?.(entityIri);
      deleted += 1;
      continue;
    }
    const entities = partition(m.payload);
    const byIri = new Map(entities.map((e) => [e.uri, e]));
    for (const e of entities) {
      if (e.types.some((t) => AUX_TYPES.has(t))) {
        state.auxEntities = { ...(state.auxEntities ?? {}), [e.uri]: toNTriples(e.quads) };
      }
    }
    const entity = byIri.get(entityIri);
    // Only dataset-bearing payloads become documents; aux-entity events were
    // cached above, and anything else (a bare Distribution event from a
    // foreign producer) has no parent context to re-render in v1.
    if (!entity || !entity.types.some((t) => DATASET_TYPES.has(t))) continue;
    if (input.skipUrls?.has(entityIri)) continue;
    const rendered = renderDatasetPage(entity, (iri) => byIri.get(iri)?.quads ?? null);
    distributionCount += rendered.distributions.length;
    await input.onPage?.(rendered.page);
    okCount += 1;
  }

  if (maxTs && maxTs !== cursor) state.feedCursor = maxTs;
  state.counts = { datasets: okCount, distributions: distributionCount };
  log?.info?.(
    { members: members.size, applied: okCount, deleted, pages: visited.size },
    "dcat feed walk complete",
  );
  return { ...EMPTY_OUTCOME, okCount, dcat: { mode: "feed", notModified: false } };
}
