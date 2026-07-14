import { redirect } from "@/i18n/navigation";
import type { AppLocale } from "@/i18n/routing";
import { loadDataSource } from "@/lib/data-sources/data-sources";
import { listCollectionsWithStats } from "@/lib/providers/collections";

export default async function SourceRedirectPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: AppLocale; sourceId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { locale, sourceId } = await params;
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(await searchParams)) {
    if (Array.isArray(value)) {
      for (const item of value) query.append(key, item);
    } else if (value !== undefined) {
      query.set(key, value);
    }
  }
  const withQuery = (href: string) => {
    const suffix = query.toString();
    return suffix ? `${href}?${suffix}` : href;
  };
  const source = await loadDataSource(sourceId);
  // Mirrors hrefFor() in ../sources-table.tsx — each kind lands on its
  // management surface; manual uploads live inside their collection.
  if (source?.kind === "web" && source.crawlSourceId) {
    redirect({ href: withQuery(`/crawls/${source.crawlSourceId}`), locale });
  }
  if (source?.kind === "push") {
    redirect({ href: withQuery(`/sources/push/${source.id}`), locale });
  }
  if (source?.kind === "dataset") {
    redirect({ href: withQuery(`/sources/dataset/${source.id}`), locale });
  }
  if (source?.kind === "curated") {
    redirect({ href: withQuery(`/sources/curated/${source.id}`), locale });
  }
  const collection = source
    ? (await listCollectionsWithStats()).find((candidate) => candidate.id === source.collectionId)
    : null;
  // Upload containers land on the kunskapsyta's source catalog tab.
  if (source?.kind === "manual_upload") query.set("tab", "crawls");
  redirect({
    href: collection ? withQuery(`/collections/${collection.slug}`) : "/sources",
    locale,
  });
}
