/** Best in-app surface for a flagged document: crawl source, push source, or collection. */
export function documentDetailHref(d: {
  crawlSourceId: string | null;
  dataSourceKind: string;
  dataSourceId: string;
  collectionSlug: string;
}): string {
  if (d.crawlSourceId !== null) return `/crawls/${d.crawlSourceId}`;
  if (d.dataSourceKind === "push") return `/sources/push/${d.dataSourceId}`;
  return `/collections/${d.collectionSlug}`;
}
