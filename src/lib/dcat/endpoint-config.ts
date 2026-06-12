/**
 * Per-endpoint DCAT publishing config, stored in `mcp_server.dcat` (null =
 * the endpoint's DCAT surface is off). The publisher fields cover what
 * DCAT-AP-SE 3.0.1 makes mandatory on Catalog/Dataset/Agent; the catalog
 * license itself is always CC0 (SE rule) and not configurable.
 */
export type DcatEndpointConfig = {
  catalogTitle: string;
  catalogDescription: string;
  publisher: {
    name: string;
    /** EU NAL publisher-type IRI, e.g. http://purl.org/adms/publishertype/LocalAuthority */
    type: string;
    /** Canonical organization IRI; defaults to {base}/dcat/{slug}#publisher. */
    iri?: string;
  };
  /** Distribution-level license IRI; unset = distributions carry no license. */
  distributionLicense?: string;
};
