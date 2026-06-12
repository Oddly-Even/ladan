/**
 * The unified "files interface": an endpoint (template-backed `mcp_server`)
 * can expose a virtual filesystem of files. One interface for every template
 * kind — knowledge endpoints expose their collections' documents and uploaded
 * files, management exposes generated exports — so downstream projections
 * (the DCAT catalog/feed, later MCP resources) never special-case a template.
 */

export type EndpointFile = {
  /** Stable decoded path segments, unique within the endpoint. */
  path: string[];
  title: string;
  /** DCAT-AP-SE requires dcterms:description on Dataset — must be non-empty. */
  description: string;
  /** IANA media type of the downloadable bytes ("text/csv", "text/markdown", ...). */
  mediaType: string;
  sizeBytes?: number;
  issuedAt?: Date | null;
  modifiedAt: Date | null;
  /** Hex content fingerprint when cheaply available (catalog ETag + feed idempotency). */
  contentHash?: string;
  /**
   * Logical grouping rendered as a dcat:DatasetSeries: files sharing `key`
   * become Datasets linked dcat:inSeries to one series entity. Absent = the
   * file's Dataset stands alone in the catalog.
   */
  series?: { key: string; title: string; description: string };
};

export type EndpointFileContent = {
  mediaType: string;
  body: ReadableStream<Uint8Array> | Buffer | string;
  sizeBytes?: number;
  etag?: string;
};

/**
 * Per-template capability, sibling of `materialize()`. Unlike `materialize`,
 * implementations MAY do I/O — the DCAT routes are the only callers.
 * `params` are the server's resolved parameter values (collection params
 * already resolved to ids, same shape `materialize` receives).
 */
export type EndpointFilesProvider = {
  list(params: Record<string, unknown>): Promise<EndpointFile[]>;
  /** Resolve one path to streamable bytes for the download route; null = 404. */
  open(params: Record<string, unknown>, path: string[]): Promise<EndpointFileContent | null>;
};
