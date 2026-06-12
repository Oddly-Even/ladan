/**
 * IRI scheme for the DCAT producer surface. Everything is rooted at
 * `{base}/dcat/{slug}` (base = PUBLIC_BASE_URL, slug = mcp_server.slug):
 *
 *   {root}#catalog                      dcat:Catalog
 *   {root}#publisher                    foaf:Agent (unless config overrides)
 *   {root}/series/{key}#series          dcat:DatasetSeries
 *   {root}/files/{path…}                distribution download URL (the route)
 *   {root}/files/{path…}#dataset        dcat:Dataset
 *   {root}/files/{path…}#distribution   dcat:Distribution
 *   {root}/feed                         DCAT-AP Feeds page 0; /feed/page/{n}
 *
 * All IRIs are absolute and fragment-based off real dereferenceable URLs —
 * the dataportal.se harvesting rules require stable absolute IRIs and no
 * blank nodes on primary entities.
 */

export function dcatRoot(baseUrl: string, slug: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/dcat/${encodeURIComponent(slug)}`;
}

export function encodeFilePath(path: string[]): string {
  return path.map(encodeURIComponent).join("/");
}

export const catalogIri = (root: string) => `${root}#catalog`;
export const publisherIri = (root: string) => `${root}#publisher`;
export const seriesIri = (root: string, key: string) =>
  `${root}/series/${encodeURIComponent(key)}#series`;
export const downloadUrl = (root: string, path: string[]) =>
  `${root}/files/${encodeFilePath(path)}`;
export const datasetIri = (root: string, path: string[]) => `${downloadUrl(root, path)}#dataset`;
export const distributionIri = (root: string, path: string[]) =>
  `${downloadUrl(root, path)}#distribution`;
export const feedStreamIri = (root: string) => `${root}/feed#stream`;
export const feedPageUrl = (root: string, page: number) =>
  page === 0 ? `${root}/feed` : `${root}/feed/page/${page}`;

/** Activity IRI for a feed member — `token` must be unique per event. */
export function activityIri(entityIri: string, token: string | number): string {
  return `${entityIri}${entityIri.includes("#") ? "?activity=" : "#activity-"}${token}`;
}
