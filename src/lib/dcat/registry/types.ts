/**
 * Types for the EntryStore registry client (dataportal.se's backing store).
 * Generic over the base URL — any EntryScape Registry deployment works — with
 * Sveriges dataportal as the default consumer.
 */

export const DATAPORTAL_BASE_URL = "https://admin.dataportal.se";

/** Resource types the portal's "data & API:er" search spans. */
export const DATAPORTAL_RESOURCE_TYPES = ["dataset", "data_service", "dataset_series"] as const;
export type DataportalResourceType = (typeof DATAPORTAL_RESOURCE_TYPES)[number];

export const RESOURCE_TYPE_IRIS: Record<DataportalResourceType, string> = {
  dataset: "http://www.w3.org/ns/dcat#Dataset",
  // The portal indexes standalone APIs under EntryScape's own type, not
  // dcat:DataService (the metadata export carries both).
  data_service: "http://entryscape.com/terms/IndependentDataService",
  dataset_series: "http://www.w3.org/ns/dcat#DatasetSeries",
};

/**
 * adms publisher-type vocabulary as faceted by the portal (counts verified
 * live 2026-06). Labels come from the message catalogs, keyed by the IRI tail.
 */
export const PUBLISHER_TYPE_IRIS = [
  "http://purl.org/adms/publishertype/NationalAuthority",
  "http://purl.org/adms/publishertype/RegionalAuthority",
  "http://purl.org/adms/publishertype/LocalAuthority",
  "http://purl.org/adms/publishertype/Academia-ScientificOrganisation",
  "http://purl.org/adms/publishertype/NonGovernmentalOrganisation",
  "http://purl.org/adms/publishertype/NonProfitOrganisation",
  "http://purl.org/adms/publishertype/Company",
] as const;

/** Facet dimensions the client requests and decodes. */
export type DataportalFacetKey =
  | "publisherType"
  | "publisher"
  | "theme"
  | "format"
  | "license"
  | "accrualPeriodicity"
  | "hvdCategory"
  | "accessRights";

export const ACCESS_RIGHT_IRIS = {
  public: "http://publications.europa.eu/resource/authority/access-right/PUBLIC",
  nonPublic: "http://publications.europa.eu/resource/authority/access-right/NON_PUBLIC",
  restricted: "http://publications.europa.eu/resource/authority/access-right/RESTRICTED",
} as const;

/** The six EU high-value-dataset categories the portal's HVD filter offers. */
export const HVD_CATEGORY_IRIS = [
  "http://data.europa.eu/bna/c_164e0bf5",
  "http://data.europa.eu/bna/c_a9135398",
  "http://data.europa.eu/bna/c_ac64a52d",
  "http://data.europa.eu/bna/c_b79e35eb",
  "http://data.europa.eu/bna/c_dd313021",
  "http://data.europa.eu/bna/c_e1da4e07",
] as const;

export type DataportalFacetValue = { value: string; count: number };

/**
 * Multi-value filters OR within a facet and AND across facets, matching the
 * portal's own behavior (verified live: `(publisher:A OR publisher:B)` sums
 * the per-publisher counts).
 */
export type DataportalSearchFilters = {
  /** Free-text query (matched against title, description, keywords, all). */
  freeText?: string;
  /** Resource types to include; defaults to all three. */
  resourceTypes?: readonly DataportalResourceType[];
  /** dcterms:publisher IRIs, e.g. http://dataportal.se/organisation/SE2120002411 */
  publisherUris?: readonly string[];
  /** adms publisher-type IRIs (matched on the related publisher entity). */
  publisherTypeUris?: readonly string[];
  /** EU data-theme IRIs (dcat:theme). */
  themeUris?: readonly string[];
  /** dcterms:format literals, e.g. "application/json". */
  formats?: readonly string[];
  /** dcterms:license IRIs. */
  licenseUris?: readonly string[];
  /** dcterms:accrualPeriodicity IRIs (EU frequency NAL). */
  accrualPeriodicityUris?: readonly string[];
  /** dcatap:hvdCategory IRIs (EU high-value-dataset categories). */
  hvdCategoryUris?: readonly string[];
  /** dcterms:accessRights IRIs — open + protected combine into one OR clause. */
  accessRightsUris?: readonly string[];
  /** Only entries whose dcterms:subject sits under the INSPIRE TopicCategory
   * codelist — the portal's "Nationella grunddata" checkbox. */
  nationalBasicData?: boolean;
  /** Only entries declaring any dcterms:conformsTo — "Följer specifikation". */
  conformsToSpec?: boolean;
  /** Only APIs: rdfType IndependentDataService OR ServedByDataService. */
  apisOnly?: boolean;
  /** Only dataset series — narrows the type clause to dcat:DatasetSeries. */
  seriesOnly?: boolean;
  /** Members of one series (dcat:inSeries) — disables the series-member
   * collapse, since the two would contradict. */
  inSeriesUri?: string;
};

export type DataportalHit = {
  contextId: string;
  entryId: string;
  /** The dataset's own IRI (set by the publisher). */
  resourceUri: string;
  title: string | null;
  description: string | null;
  publisherUri: string | null;
  /** dcterms:issued on the dataset (publication date). */
  issued: string | null;
  /** dcterms:modified on the dataset when present (ISO date or dateTime). */
  modified: string | null;
  /** The registry entry's dcterms:created — when the portal first saw it. */
  entryCreated: string | null;
  /** The registry entry's dcterms:modified — last harvest change. */
  entryModified: string | null;
  keywords: string[];
  /** dcat:theme IRIs. */
  themes: string[];
  licenseUri: string | null;
  /** EU access-right IRI (PUBLIC / RESTRICTED / NON_PUBLIC). */
  accessRightsUri: string | null;
  /** dcterms:conformsTo IRIs (specs / API documentation). */
  conformsTo: string[];
  /** dcat:landingPage — the portal's "Information om åtkomst" link. */
  landingPage: string | null;
  /** dcat:endpointURL when the hit is a data service. */
  endpointUrl: string | null;
  /** es:servedByDataService — the API serving this dataset. */
  servedByDataService: string | null;
  distributionCount: number;
  /** dcterms:format literals across the hit's metadata closure. */
  formats: string[];
  /** Which resource types matched (dataset / data_service / dataset_series). */
  resourceTypes: DataportalResourceType[];
};

/**
 * The portal's detail-page path differs per resource type: data services live
 * under /dataservice/ and series under /dataset-series/ (verified live; the
 * /datasets/ path also responds for them but is not what the portal links).
 */
export function dataportalDetailUrl(
  resourceTypes: readonly DataportalResourceType[],
  contextId: string,
  entryId: string,
): string {
  const path = resourceTypes.includes("data_service")
    ? "dataservice"
    : resourceTypes.includes("dataset_series")
      ? "dataset-series"
      : "datasets";
  return `https://www.dataportal.se/${path}/${contextId}_${entryId}`;
}

export type DataportalSearchResult = {
  total: number;
  offset: number;
  limit: number;
  hits: DataportalHit[];
  facets: Partial<Record<DataportalFacetKey, DataportalFacetValue[]>>;
};
