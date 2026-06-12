/**
 * EntryStore search client for dataportal.se (and any EntryScape Registry).
 *
 * The Solr index addresses RDF predicates through hashed field names:
 * `metadata.predicate.uri.<first-8-hex-of-md5(predicateIRI)>` for IRI objects,
 * `metadata.predicate.literal_s.<hash>` for literals, and a `related.` prefix
 * for predicates on a referenced entity (e.g. the publisher's dcterms:type).
 * This is an EntryStore implementation detail, not a documented contract —
 * the unit tests pin the hash function against known-good field names
 * captured from the live portal.
 *
 * API docs: https://docs.dataportal.se/registry/api/ and
 * https://entrystore.org/kb/search/. Open and unauthenticated; calls happen
 * at operator configuration time only (never on the serving path).
 */
import { createHash } from "node:crypto";
import { listMunicipalities } from "@/lib/municipalities";
import type { Quad } from "n3";
import { detectFormat, parseRdf } from "@/lib/dcat/rdf/parse";
import { toDefaultGraph } from "@/lib/dcat/rdf/hash";
import { partition } from "@/lib/dcat/rdf/partition";
import { NS, curie } from "@/lib/dcat/rdf/namespaces";
import { renderDatasetPage } from "@/lib/dcat/consumer/render";
import type { DcatDatasetMetadata } from "@/lib/dcat/consumer/types";
import {
  DATAPORTAL_BASE_URL,
  DATAPORTAL_RESOURCE_TYPES,
  RESOURCE_TYPE_IRIS,
  type DataportalFacetKey,
  type DataportalFacetValue,
  type DataportalHit,
  type DataportalResourceType,
  type DataportalSearchFilters,
  type DataportalSearchResult,
} from "./types";

const FETCH_TIMEOUT_MS = 15_000;
export const DATAPORTAL_MAX_LIMIT = 100;

/** Env override points at another EntryStore registry (also used by tests). */
export function dataportalBaseUrl(): string {
  return process.env.DATAPORTAL_BASE_URL || DATAPORTAL_BASE_URL;
}

const DCTERMS = "http://purl.org/dc/terms/";
const DCAT = "http://www.w3.org/ns/dcat#";

export function predicateField(
  predicateIri: string,
  opts: { object?: "uri" | "literal_s"; related?: boolean } = {},
): string {
  const hash = createHash("md5").update(predicateIri).digest("hex").slice(0, 8);
  const base = `metadata.predicate.${opts.object ?? "uri"}.${hash}`;
  return opts.related ? `related.${base}` : base;
}

const FIELD = {
  publisher: predicateField(DCTERMS + "publisher"),
  publisherType: predicateField(DCTERMS + "type", { related: true }),
  theme: predicateField(DCAT + "theme"),
  format: predicateField(DCTERMS + "format", { object: "literal_s" }),
  license: predicateField(DCTERMS + "license"),
  accrualPeriodicity: predicateField(DCTERMS + "accrualPeriodicity"),
  hvdCategory: predicateField("http://data.europa.eu/r5r/hvdCategory"),
  accessRights: predicateField(DCTERMS + "accessRights"),
  subject: predicateField(DCTERMS + "subject"),
  conformsTo: predicateField(DCTERMS + "conformsTo"),
  inSeries: predicateField(DCAT + "inSeries"),
} as const;

/** "API/Datatjänst" spans standalone APIs and datasets served by one. */
const API_TYPE_IRIS = [
  "http://entryscape.com/terms/IndependentDataService",
  "http://entryscape.com/terms/ServedByDataService",
];

const INSPIRE_TOPIC_PREFIX = "http://inspire.ec.europa.eu/metadata-codelist/TopicCategory/";

/** IRIs are controlled values: only `:` needs escaping (matches the portal). */
function escapeUri(value: string): string {
  return value.replaceAll(":", "\\:");
}

/** Free text goes into the query string — escape the Lucene special set. */
export function escapeFreeText(value: string): string {
  return value.replace(/[+\-&|!(){}[\]^"~*?:\\/]/g, "\\$&");
}

/**
 * Build the Solr query with literal spaces — the caller passes it through
 * URLSearchParams, which encodes spaces as `+` and percent-encodes `#`/`\`
 * (IRIs like dcat#Dataset would otherwise truncate at the URL fragment).
 */
export function buildSolrQuery(filters: DataportalSearchFilters): string {
  // The API / series toggles narrow the type clause (portal "customSearch");
  // both checked means the union of the two special sets.
  const typeIris =
    filters.apisOnly || filters.seriesOnly
      ? [
          ...(filters.apisOnly ? API_TYPE_IRIS : []),
          ...(filters.seriesOnly ? [RESOURCE_TYPE_IRIS.dataset_series] : []),
        ]
      : (filters.resourceTypes?.length ? filters.resourceTypes : DATAPORTAL_RESOURCE_TYPES).map(
          (t) => RESOURCE_TYPE_IRIS[t],
        );
  const types = typeIris.map((iri) => `rdfType:${escapeUri(iri)}`).join(" OR ");
  const clauses = [`public:true`, `(${types})`];

  const text = filters.freeText?.trim();
  if (text) {
    const terms = text
      .split(/\s+/)
      .map(escapeFreeText)
      .filter((t) => t.length > 0);
    for (const t of terms) {
      clauses.push(`(title:${t}* OR description:${t}* OR tag.literal:${t}* OR all:${t}*)`);
    }
  }

  // Values OR within a facet, facets AND with each other (portal behavior).
  const facetClause = (
    field: string,
    values: readonly string[] | undefined,
    escape: (v: string) => string,
  ) => {
    if (!values?.length) return;
    clauses.push(`(${values.map((v) => `${field}:${escape(v)}`).join(" OR ")})`);
  };
  facetClause(FIELD.publisher, filters.publisherUris, escapeUri);
  facetClause(FIELD.publisherType, filters.publisherTypeUris, escapeUri);
  facetClause(FIELD.theme, filters.themeUris, escapeUri);
  facetClause(FIELD.format, filters.formats, escapeFreeText);
  facetClause(FIELD.license, filters.licenseUris, escapeUri);
  facetClause(FIELD.accrualPeriodicity, filters.accrualPeriodicityUris, escapeUri);
  facetClause(FIELD.hvdCategory, filters.hvdCategoryUris, escapeUri);
  facetClause(FIELD.accessRights, filters.accessRightsUris, escapeUri);
  if (filters.nationalBasicData)
    clauses.push(`(${FIELD.subject}:${escapeUri(INSPIRE_TOPIC_PREFIX)}*)`);
  if (filters.conformsToSpec) clauses.push(`(${FIELD.conformsTo}:*)`);
  if (filters.inSeriesUri) {
    // Listing one series' members — the collapse below would contradict it.
    clauses.push(`(${FIELD.inSeries}:${escapeUri(filters.inSeriesUri)})`);
  } else {
    // Collapse series members like the portal does — the series itself matches.
    clauses.push(`NOT(${FIELD.inSeries}:*)`);
  }

  return clauses.join(" AND ");
}

const FACET_FIELDS: Record<DataportalFacetKey, string> = {
  publisherType: FIELD.publisherType,
  publisher: FIELD.publisher,
  theme: FIELD.theme,
  format: FIELD.format,
  license: FIELD.license,
  accrualPeriodicity: FIELD.accrualPeriodicity,
  hvdCategory: FIELD.hvdCategory,
  accessRights: FIELD.accessRights,
};

// ---------------------------------------------------------------------------
// Response parsing (EntryStore RDF/JSON)
// ---------------------------------------------------------------------------

type RdfJsonValue = { type: string; value: string; lang?: string };
type RdfJsonGraph = Record<string, Record<string, RdfJsonValue[]>>;

type SearchChild = {
  contextId: string;
  entryId: string;
  info?: RdfJsonGraph;
  metadata?: RdfJsonGraph;
};

type SearchResponse = {
  results: number;
  offset: number;
  limit: number;
  resource: { children: SearchChild[] };
  facetFields?: Array<{ name: string; values: Array<{ name: string; count: number }> }>;
};

/** Swedish first, then untagged, then anything — mirrors the consumer's pickLiteral. */
function pickRdfJsonLiteral(
  graph: RdfJsonGraph,
  subject: string,
  predicate: string,
): string | null {
  const values = graph[subject]?.[predicate]?.filter((v) => v.type === "literal") ?? [];
  return (
    (
      values.find((v) => v.lang?.toLowerCase().startsWith("sv")) ??
      values.find((v) => !v.lang) ??
      values[0]
    )?.value ?? null
  );
}

const ES_RESOURCE = "http://entrystore.org/terms/resource";

function objectValues(graph: RdfJsonGraph, subject: string, predicate: string): string[] {
  return (graph[subject]?.[predicate] ?? []).map((v) => v.value);
}

function parseHit(child: SearchChild): DataportalHit | null {
  const metadata = child.metadata ?? {};
  const info = child.info ?? {};
  const infoSubject = Object.keys(info)[0];
  const resourceUri =
    (infoSubject ? info[infoSubject]?.[ES_RESOURCE]?.[0]?.value : undefined) ??
    Object.keys(metadata).find((s) => metadata[s]?.[DCTERMS + "title"]) ??
    Object.keys(metadata)[0];
  if (!resourceUri) return null;

  const typeIris = (
    metadata[resourceUri]?.["http://www.w3.org/1999/02/22-rdf-syntax-ns#type"] ?? []
  ).map((v) => v.value);
  const resourceTypes = (
    Object.entries(RESOURCE_TYPE_IRIS) as Array<[DataportalResourceType, string]>
  )
    .filter(
      ([, iri]) =>
        typeIris.includes(iri) ||
        (iri === RESOURCE_TYPE_IRIS.data_service && typeIris.includes(DCAT + "DataService")),
    )
    .map(([key]) => key);

  const formats = [
    ...new Set(
      Object.keys(metadata).flatMap((s) =>
        (metadata[s]?.[DCTERMS + "format"] ?? [])
          .filter((v) => v.type === "literal")
          .map((v) => v.value),
      ),
    ),
  ].sort();

  const keywords = (metadata[resourceUri]?.[DCAT + "keyword"] ?? [])
    .filter((v) => v.type === "literal")
    .map((v) => v.value);

  return {
    contextId: child.contextId,
    entryId: child.entryId,
    resourceUri,
    title: pickRdfJsonLiteral(metadata, resourceUri, DCTERMS + "title"),
    description: pickRdfJsonLiteral(metadata, resourceUri, DCTERMS + "description"),
    publisherUri: objectValues(metadata, resourceUri, DCTERMS + "publisher")[0] ?? null,
    issued: pickRdfJsonLiteral(metadata, resourceUri, DCTERMS + "issued"),
    modified: pickRdfJsonLiteral(metadata, resourceUri, DCTERMS + "modified"),
    entryCreated: infoSubject
      ? (pickRdfJsonLiteral(info, infoSubject, DCTERMS + "created") ?? null)
      : null,
    entryModified: infoSubject
      ? (pickRdfJsonLiteral(info, infoSubject, DCTERMS + "modified") ?? null)
      : null,
    keywords: [...new Set(keywords)],
    themes: [...new Set(objectValues(metadata, resourceUri, DCAT + "theme"))].sort(),
    licenseUri: objectValues(metadata, resourceUri, DCTERMS + "license")[0] ?? null,
    accessRightsUri: objectValues(metadata, resourceUri, DCTERMS + "accessRights")[0] ?? null,
    conformsTo: [...new Set(objectValues(metadata, resourceUri, DCTERMS + "conformsTo"))].sort(),
    landingPage: objectValues(metadata, resourceUri, DCAT + "landingPage")[0] ?? null,
    endpointUrl: objectValues(metadata, resourceUri, DCAT + "endpointURL")[0] ?? null,
    servedByDataService:
      objectValues(metadata, resourceUri, "http://entryscape.com/terms/servedByDataService")[0] ??
      null,
    distributionCount: objectValues(metadata, resourceUri, DCAT + "distribution").length,
    formats,
    resourceTypes,
  };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Sort orders the registry accepts (verified live: `title` returns 400, so
 * relevance and entry-modified recency are what's on offer — `modified` is
 * the registry entry's change time, the field the official docs sort on).
 */
export const DATAPORTAL_SORTS = ["relevance", "modified_desc", "modified_asc"] as const;
export type DataportalSort = (typeof DATAPORTAL_SORTS)[number];

const SOLR_SORT: Record<DataportalSort, string> = {
  relevance: "score desc",
  modified_desc: "modified desc",
  modified_asc: "modified asc",
};

export type SearchDatasetsOptions = {
  baseUrl?: string;
  filters?: DataportalSearchFilters;
  limit?: number;
  offset?: number;
  sort?: DataportalSort;
  /** Request facet counts for the filter UI. */
  withFacets?: boolean;
};

async function entrystoreSearch(baseUrl: string, params: URLSearchParams): Promise<SearchResponse> {
  params.set("type", "solr");
  const res = await fetch(`${baseUrl}/store/search?${params.toString()}`, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`EntryStore search failed: HTTP ${res.status}`);
  return (await res.json()) as SearchResponse;
}

export function datasetMetadataUrl(baseUrl: string, contextId: string, entryId: string): string {
  return `${baseUrl}/store/${encodeURIComponent(contextId)}/metadata/${encodeURIComponent(entryId)}?recursive=dcat&format=text/turtle`;
}

const DETAIL_RENDERED_TYPES = [
  NS.dcat + "Dataset",
  NS.dcat + "DatasetSeries",
  NS.dcat + "DataService",
];

export type DataportalPropertyValue = {
  text: string;
  /** Set when the value is (or labels) a dereferenceable URI. */
  href?: string;
};

export type DataportalProperty = {
  /** CURIE-compacted predicate, e.g. `dcterms:spatial`. */
  predicate: string;
  values: DataportalPropertyValue[];
};

export type DataportalDatasetDetails = {
  /** The same markdown a harvested dataset gets (consumer renderer). */
  markdown: string;
  /** Structured projection; `entityNt` is dropped to keep the wire light. */
  metadata: Omit<DcatDatasetMetadata, "entityNt">;
  /** EVERY property on the entity, untyped — vocabularies we don't model
   * (contact point, spatial, temporal, language, …) come through here. */
  properties: DataportalProperty[];
};

const LABEL_PREDICATES = [
  NS.vcard + "fn",
  NS.foaf + "name",
  DCTERMS + "title",
  "http://www.w3.org/2000/01/rdf-schema#label",
];

/** All entity properties as displayable predicate → values rows. */
function projectProperties(entityUri: string, quads: Quad[]): DataportalProperty[] {
  const bySubject = new Map<string, Quad[]>();
  for (const q of quads) {
    const list = bySubject.get(q.subject.value);
    if (list) list.push(q);
    else bySubject.set(q.subject.value, [q]);
  }

  const labelOf = (iri: string): string | null => {
    const subjectQuads = bySubject.get(iri) ?? [];
    for (const predicate of LABEL_PREDICATES) {
      const literals = subjectQuads.filter(
        (q) => q.predicate.value === predicate && q.object.termType === "Literal",
      );
      const pick =
        literals.find((q) =>
          (q.object as { language?: string }).language?.toLowerCase().startsWith("sv"),
        ) ?? literals[0];
      if (pick) return pick.object.value;
    }
    return null;
  };

  /** A blank node (temporal extent, address…) inlined as its literal leaves. */
  const blankSummary = (id: string): string =>
    (bySubject.get(id) ?? [])
      .filter((q) => q.object.termType === "Literal")
      .map((q) => `${curie(q.predicate.value)}: ${q.object.value}`)
      .join(", ");

  const byPredicate = new Map<string, DataportalPropertyValue[]>();
  for (const q of bySubject.get(entityUri) ?? []) {
    const predicate = curie(q.predicate.value);
    const values = byPredicate.get(predicate) ?? [];
    let value: DataportalPropertyValue;
    if (q.object.termType === "Literal") {
      value = { text: q.object.value };
    } else if (q.object.termType === "BlankNode") {
      value = { text: blankSummary(q.object.value) || q.object.value };
    } else {
      const label = labelOf(q.object.value);
      value = {
        text: label ?? q.object.value,
        ...(q.object.value.startsWith("http") ? { href: q.object.value } : {}),
      };
    }
    if (!values.some((v) => v.text === value.text && v.href === value.href)) values.push(value);
    byPredicate.set(predicate, values);
  }
  return [...byPredicate.entries()]
    .map(([predicate, values]) => ({ predicate, values }))
    .sort((a, b) => a.predicate.localeCompare(b.predicate));
}

/**
 * Fetch one entry's full DCAT export and project it through the consumer
 * renderer — the search API's hit payload carries only the dataset's own
 * properties, so distribution access/download URLs come from here.
 * Returns null when the entry has no dataset/service/series entity.
 */
export async function fetchDatasetDetails(
  baseUrl: string,
  contextId: string,
  entryId: string,
): Promise<DataportalDatasetDetails | null> {
  const url = datasetMetadataUrl(baseUrl, contextId, entryId);
  const res = await fetch(url, {
    headers: { accept: "text/turtle" },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`EntryStore metadata fetch failed: HTTP ${res.status}`);
  const content = await res.text();
  const quads = toDefaultGraph(
    await parseRdf(
      content,
      detectFormat({
        contentType: res.headers.get("content-type") ?? undefined,
        path: url,
        content,
      }),
      url,
    ),
  );
  const entities = partition(quads);
  const byIri = new Map(entities.map((e) => [e.uri, e]));
  const entity = entities.find((e) => e.types.some((t) => DETAIL_RENDERED_TYPES.includes(t)));
  if (!entity) return null;
  const { page } = renderDatasetPage(entity, (iri) => byIri.get(iri)?.quads ?? null);
  const { entityNt: _entityNt, ...metadata } = page.metadata as unknown as DcatDatasetMetadata;
  return { markdown: page.rawText, metadata, properties: projectProperties(entity.uri, quads) };
}

/** Which filter field carries each facet dimension's selection. */
const FILTER_BY_FACET: Record<DataportalFacetKey, keyof DataportalSearchFilters> = {
  publisherType: "publisherTypeUris",
  publisher: "publisherUris",
  theme: "themeUris",
  format: "formats",
  license: "licenseUris",
  accrualPeriodicity: "accrualPeriodicityUris",
  hvdCategory: "hvdCategoryUris",
  accessRights: "accessRightsUris",
};

function parseFacets(
  data: SearchResponse,
): Partial<Record<DataportalFacetKey, DataportalFacetValue[]>> {
  const facets: Partial<Record<DataportalFacetKey, DataportalFacetValue[]>> = {};
  for (const ff of data.facetFields ?? []) {
    const key = (Object.entries(FACET_FIELDS) as Array<[DataportalFacetKey, string]>).find(
      ([, field]) => field === ff.name,
    )?.[0];
    if (!key) continue;
    facets[key] = ff.values.map((v) => ({ value: v.name, count: v.count }));
  }
  return facets;
}

export async function searchDatasets(
  opts: SearchDatasetsOptions = {},
): Promise<DataportalSearchResult> {
  const baseUrl = opts.baseUrl ?? dataportalBaseUrl();
  const filters = opts.filters ?? {};
  const limit = Math.min(Math.max(opts.limit ?? 20, 1), DATAPORTAL_MAX_LIMIT);
  const offset = Math.max(opts.offset ?? 0, 0);
  const params = new URLSearchParams();
  params.set("query", buildSolrQuery(filters));
  params.set("limit", String(limit));
  params.set("offset", String(offset));
  params.set("sort", SOLR_SORT[opts.sort ?? "relevance"]);
  if (opts.withFacets) {
    params.set("facetFields", Object.values(FACET_FIELDS).join(","));
    params.set("facetLimit", "1000");
  }

  // A selected facet would filter ITS OWN option list down to the selection
  // (pick "Sundsvall" and no other organisation remains pickable). Like the
  // portal, each facet with a selection gets its options from an extra query
  // that omits that facet's own clause but keeps everything else.
  const exclusionFacets = !opts.withFacets
    ? []
    : (Object.keys(FILTER_BY_FACET) as DataportalFacetKey[]).filter(
        (key) =>
          ((filters[FILTER_BY_FACET[key]] as readonly string[] | undefined) ?? []).length > 0,
      );

  const [data, ...exclusions] = await Promise.all([
    entrystoreSearch(baseUrl, params),
    ...exclusionFacets.map((key) => {
      const sub = new URLSearchParams();
      sub.set("query", buildSolrQuery({ ...filters, [FILTER_BY_FACET[key]]: undefined }));
      sub.set("limit", "1");
      sub.set("facetFields", FACET_FIELDS[key]);
      sub.set("facetLimit", "1000");
      return entrystoreSearch(baseUrl, sub);
    }),
  ]);

  const facets = parseFacets(data);
  exclusionFacets.forEach((key, i) => {
    const excluded = parseFacets(exclusions[i]!)[key];
    if (excluded) facets[key] = excluded;
  });

  return {
    total: data.results,
    offset: data.offset,
    limit: data.limit,
    hits: (data.resource?.children ?? []).map(parseHit).filter((h): h is DataportalHit => !!h),
    facets,
  };
}

// ---------------------------------------------------------------------------
// Organisation-name resolution
// ---------------------------------------------------------------------------

const FOAF_NAME = "http://xmlns.com/foaf/0.1/name";
const ORG_URI_RE = /^https?:\/\/dataportal\.se\/organisation\/SE(\d{10})$/;
const RESOLVE_BATCH = 20;

const orgNameCache = new Map<string, string>();

let municipalitiesByOrgNr: Map<string, string> | null = null;
function municipalityName(orgNr: string): string | null {
  if (!municipalitiesByOrgNr) {
    municipalitiesByOrgNr = new Map(
      listMunicipalities()
        .filter((m) => m.orgNumber)
        .map((m) => [m.orgNumber!.replaceAll(/\D/g, ""), m.name]),
    );
  }
  return municipalitiesByOrgNr.get(orgNr) ?? null;
}

/**
 * Resolve publisher URIs to display names. Kommun org numbers resolve from
 * the local municipality registry; everything else falls back to batched
 * `resource:` lookups against the registry (foaf:name on the agent entity).
 * Unresolvable URIs are omitted from the result.
 */
export async function resolveOrganisationNames(
  baseUrl: string,
  uris: string[],
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const remote: string[] = [];

  for (const uri of [...new Set(uris)]) {
    const cached = orgNameCache.get(uri);
    if (cached) {
      out[uri] = cached;
      continue;
    }
    const orgNr = ORG_URI_RE.exec(uri)?.[1];
    const local = orgNr ? municipalityName(orgNr) : null;
    if (local) {
      orgNameCache.set(uri, local);
      out[uri] = local;
    } else {
      remote.push(uri);
    }
  }

  for (let i = 0; i < remote.length; i += RESOLVE_BATCH) {
    const batch = remote.slice(i, i + RESOLVE_BATCH);
    const params = new URLSearchParams();
    params.set(
      "query",
      `public:true AND (${batch.map((u) => `resource:${escapeUri(u)}`).join(" OR ")})`,
    );
    params.set("limit", String(RESOLVE_BATCH));
    const data = await entrystoreSearch(baseUrl, params);
    for (const child of data.resource?.children ?? []) {
      const metadata = child.metadata ?? {};
      for (const subject of Object.keys(metadata)) {
        if (!batch.includes(subject)) continue;
        const name = pickRdfJsonLiteral(metadata, subject, FOAF_NAME);
        if (name) {
          orgNameCache.set(subject, name);
          out[subject] = name;
        }
      }
    }
  }
  return out;
}
