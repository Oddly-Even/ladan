/** Marker in `source_document.metadata.provider` for harvested DCAT datasets.
 * Harvested datasets are stored as `kind: "feed_entry"` (they are metadata
 * records from an external stream, exactly like RSS items) — this marker is
 * what distinguishes them, mirroring kravla's `FEED_PROVIDER` pattern. */
export const DCAT_PROVIDER = "dcat";

export type DcatStreamKind = "snapshot" | "dcat-ap-feed" | "versioned-ldes";

/** Per-source sync state persisted in `crawl_source.dcat_state`. */
export type DcatState = {
  /** Detected on first run, cached; null = not yet detected. */
  streamKind: DcatStreamKind | null;
  /** Catalog-snapshot conditional-GET hints (snapshot mode). */
  etag: string | null;
  lastModified: string | null;
  /** Newest applied `as:published` (feed mode). */
  feedCursor: string | null;
  lastSuccessAt: string | null;
  lastError: { at: string; message: string } | null;
  counts?: { datasets: number; distributions: number };
  /**
   * Standalone non-dataset entities (foaf:Agent, vcard:*, LicenseDocument…),
   * IRI → canonical N-Triples. Label resolution for dataset rendering —
   * needed in feed mode, where an aux entity may arrive in its own event.
   */
  auxEntities?: Record<string, string>;
};

export const EMPTY_DCAT_STATE: DcatState = {
  streamKind: null,
  etag: null,
  lastModified: null,
  feedCursor: null,
  lastSuccessAt: null,
  lastError: null,
};

export type DcatDistributionMeta = {
  iri: string;
  downloadUrl: string | null;
  accessUrl: string | null;
  mediaType: string | null;
  title: string | null;
  byteSize: number | null;
  /** dcterms:conformsTo — spec / API-documentation IRIs (e.g. an OpenAPI page). */
  conformsTo: string[];
  /** From a resolved dcat:accessService (dcat:DataService) when present. */
  endpointUrl: string | null;
  endpointDescription: string | null;
};

export function isDcatMetadata(
  metadata: Record<string, unknown> | null | undefined,
): metadata is DcatDatasetMetadata {
  return metadata?.provider === DCAT_PROVIDER && typeof metadata.entityHash === "string";
}

/** `source_document.metadata` for a harvested dataset. */
export type DcatDatasetMetadata = {
  provider: typeof DCAT_PROVIDER;
  entityIri: string;
  /** Canonical hash of the entity subgraph (observability + producer reuse). */
  entityHash: string;
  types: string[];
  landingPage: string | null;
  publisher: string | null;
  keywords: string[];
  themes: string[];
  /** dcterms:conformsTo on the entity itself. */
  conformsTo: string[];
  /** dcat:endpointURL / dcat:endpointDescription — set when the entity is a dcat:DataService. */
  endpointUrl: string | null;
  endpointDescription: string | null;
  distributions: DcatDistributionMeta[];
  /** Canonical N-Triples of the entity subgraph, for re-serving. */
  entityNt: string;
};
