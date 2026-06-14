import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { currentDomainScope, requireCan } from "@/lib/auth/authz";
import { listAllCrawlSources } from "@/lib/sources/crawl-sources";
import { listCollectionsWithStats } from "@/lib/providers/collections";
import { PageHeader } from "@/components/ui/page-header";
import { DataportalBrowser, type InstalledDataset } from "./_components/dataportal-browser";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("OpenData.dataportal");
  return { title: t("metaTitle") };
}

/** Installed dataportal sources, keyed by `${contextId}_${entryId}` parsed
 * from the derived EntryStore metadata URL (stable regardless of base URL). */
const METADATA_URL_RE = /\/store\/(\d+)\/metadata\/(\d+)\?/;

export default async function DataportalPage() {
  await requireCan("read", "Source");
  const scope = await currentDomainScope();
  const [crawlSources, collections, t] = await Promise.all([
    listAllCrawlSources(scope),
    listCollectionsWithStats(scope),
    getTranslations("OpenData.dataportal"),
  ]);

  const availableCollections = collections
    .filter((c) => !c.externallyManaged)
    .map((c) => ({ slug: c.slug, name: c.name }));

  const installed: Record<string, InstalledDataset> = {};
  for (const source of crawlSources) {
    if (!source.tags.some((tag) => tag.key === "catalog:dataportal")) continue;
    const match = METADATA_URL_RE.exec(source.url);
    if (!match) continue;
    installed[`${match[1]}_${match[2]}`] = {
      sourceId: source.id,
      paused: source.paused,
      collection: source.collections[0]
        ? { slug: source.collections[0].slug, name: source.collections[0].name }
        : null,
    };
  }

  return (
    <div>
      <PageHeader title={t("title")} subtitle={t("subtitle")} backHref="/open-data" />
      <div className="mt-8">
        <DataportalBrowser installed={installed} collections={availableCollections} />
      </div>
    </div>
  );
}
