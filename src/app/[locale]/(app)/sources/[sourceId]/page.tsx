import { redirect } from "@/i18n/navigation";
import type { AppLocale } from "@/i18n/routing";
import { loadDataSource } from "@/lib/data-sources/data-sources";
import { listCollectionsWithStats } from "@/lib/providers/collections";
import { currentDomainScope } from "@/lib/auth/authz";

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
  const suffix = query.toString();
  const scope = await currentDomainScope();
  const source = await loadDataSource(sourceId, scope);
  if (source?.kind === "web" && source.crawlSourceId) {
    redirect({
      href: suffix
        ? `/crawls/${source.crawlSourceId}?${suffix}`
        : `/crawls/${source.crawlSourceId}`,
      locale,
    });
  }
  const collection = source
    ? (await listCollectionsWithStats(scope)).find(
        (candidate) => candidate.id === source.collectionId,
      )
    : null;
  redirect({
    href: collection
      ? suffix
        ? `/collections/${collection.slug}?${suffix}`
        : `/collections/${collection.slug}`
      : "/sources",
    locale,
  });
}
