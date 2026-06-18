import { getFormatter, getTranslations } from "next-intl/server";
import type { PageRow } from "@/lib/providers/types";
import { PII_KINDS, type PiiCounts } from "@/lib/pii/kinds";
import { IndexedPagesTableClient, type SerializedLinkedFile } from "./indexed-pages-table-client";

export async function IndexedPagesTable({
  sourceId,
  crawlType,
  pages,
  total,
  page,
  pageSize,
  paginationHrefBase,
  paginationExtraParams,
  fileFilter,
  piiFilter,
  linkedFiles,
  pageStatuses,
  collectionsByUrl,
}: {
  sourceId: string;
  crawlType: string;
  pages: PageRow[];
  total: number;
  page: number;
  pageSize: number;
  paginationHrefBase: string;
  paginationExtraParams?: Record<string, string | undefined>;
  fileFilter?: { active: boolean; clearHref: string };
  piiFilter?: {
    /** Active filter value ("any" or a kind), or null when off. */
    active: string | null;
    total: number;
    options: { value: string; href: string }[];
    clearHref: string;
  };
  linkedFiles?: Record<string, SerializedLinkedFile[]>;
  pageStatuses?: Record<string, string>;
  /** Collections each URL belongs to — drives the "Kunskapsytor" column. */
  collectionsByUrl?: Record<string, { slug: string; name: string }[]>;
}) {
  const [t, format] = await Promise.all([getTranslations("Sources.indexedPages"), getFormatter()]);
  const statuses = pageStatuses ?? {};

  function piiLabelOf(counts: PiiCounts | null | undefined): string | null {
    if (!counts) return null;
    const parts = PII_KINDS.filter((kind) => (counts[kind] ?? 0) > 0).map((kind) =>
      t(`pii.kind.${kind}`, { count: counts[kind]! }),
    );
    return parts.length > 0 ? parts.join(" · ") : null;
  }

  const serializedPages = pages.map((p) => {
    // Feed entries carry richer metadata than crawled pages — surface the
    // publish date, author, and categories in the preview.
    const md = (p.metadata ?? {}) as Record<string, unknown>;
    const isFeed = md.provider === "feed";
    const publishedRaw = isFeed && typeof md.published === "string" ? md.published : null;
    const publishedMs = publishedRaw ? Date.parse(publishedRaw) : NaN;
    return {
      id: p.id,
      url: p.url,
      displayUrl: p.uri ?? p.url,
      title: p.title,
      status: statuses[p.url] ?? null,
      piiLabel: piiLabelOf(p.piiCounts),
      fetchedAt: format.dateTime(new Date(p.fetchedAt), {
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      }),
      published: Number.isNaN(publishedMs)
        ? null
        : format.dateTime(new Date(publishedMs), {
            day: "numeric",
            month: "short",
            year: "numeric",
          }),
      author: isFeed && typeof md.author === "string" ? md.author : null,
      categories:
        isFeed && Array.isArray(md.categories)
          ? md.categories.filter((c): c is string => typeof c === "string")
          : [],
      collections: collectionsByUrl?.[p.url] ?? [],
    };
  });

  const formattedLinkedFiles: Record<
    string,
    (SerializedLinkedFile & { fetchedAtFormatted: string })[]
  > = {};
  if (linkedFiles) {
    for (const [url, files] of Object.entries(linkedFiles)) {
      formattedLinkedFiles[url] = files.map((f) => ({
        ...f,
        fetchedAtFormatted: format.dateTime(new Date(f.fetchedAt), {
          day: "numeric",
          month: "short",
          hour: "2-digit",
          minute: "2-digit",
        }),
      }));
    }
  }

  const start = (page - 1) * pageSize + 1;
  const end = Math.min(page * pageSize, total);

  function hrefFor(targetPage: number): string {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(paginationExtraParams ?? {})) {
      if (v !== undefined && v !== "") params.set(k, v);
    }
    if (targetPage > 1) params.set("page", String(targetPage));
    const qs = params.toString();
    return qs ? `${paginationHrefBase}?${qs}` : paginationHrefBase;
  }

  const fileCountLabels: Record<string, string> = {};
  for (const [url, files] of Object.entries(formattedLinkedFiles)) {
    if (files.length > 0) fileCountLabels[url] = t("fileCount", { count: files.length });
  }

  return (
    <IndexedPagesTableClient
      sourceId={sourceId}
      canExcludeFromCrawls={crawlType !== "feed"}
      pages={serializedPages}
      linkedFiles={formattedLinkedFiles}
      fileCountLabels={fileCountLabels}
      labels={{
        empty: t("empty"),
        emptyWithFiles: t("emptyWithFiles"),
        fileFilterActive: t("fileFilterActive"),
        clearFileFilter: t("clearFileFilter"),
        piiBadgeAria: t("pii.badgeAria"),
        piiFilterAvailable: piiFilter ? t("pii.filterAvailable", { count: piiFilter.total }) : "",
        piiFilterActive: t("pii.filterActive"),
        piiClearFilter: t("pii.clearFilter"),
        piiOptionLabels: {
          any: t("pii.filter.any"),
          personnummer: t("pii.kindLabel.personnummer"),
          samordningsnummer: t("pii.kindLabel.samordningsnummer"),
          email: t("pii.kindLabel.email"),
        },
        columnTitle: t("columnTitle"),
        columnUrl: t("columnUrl"),
        columnCollections: t("columnCollections"),
        columnFetched: t("columnFetched"),
        columnFiles: t("columnFiles"),
        noTitle: t("noTitle"),
        showingRange: t("showingRange", {
          start: format.number(start),
          end: format.number(end),
          total: format.number(total),
        }),
        paginationLabel: t("paginationLabel"),
        previous: t("previous"),
        next: t("next"),
        previousPage: t("previousPage"),
        nextPage: t("nextPage"),
        viewContent: t("viewContent"),
        statusLabels: {
          indexed: t("status.indexed"),
          unchanged: t("status.unchanged"),
          http_error: t("status.http_error"),
          timeout: t("status.timeout"),
          fetch_error: t("status.fetch_error"),
          indexing_error: t("status.indexing_error"),
          skipped_robots: t("status.skipped_robots"),
          skipped_unavailable: t("status.skipped_unavailable"),
          unknown: t("status.unknown"),
        },
        preview: {
          empty: t("preview.empty"),
          overviewHeading: t("preview.overviewHeading"),
          overviewDescription: t("preview.overviewDescription"),
          overviewContact: t("preview.overviewContact"),
          overviewDataController: t("preview.overviewDataController"),
          overviewRequirements: t("preview.overviewRequirements"),
          overviewSteps: t("preview.overviewSteps"),
          overviewRelatedLinks: t("preview.overviewRelatedLinks"),
          overviewFlowStart: t("preview.overviewFlowStart"),
          overviewMetaDescription: t("preview.overviewMetaDescription"),
          contactDepartment: t("preview.contactDepartment"),
          contactEmail: t("preview.contactEmail"),
          contactPhone: t("preview.contactPhone"),
          dataControllerEmail: t("preview.dataControllerEmail"),
          piiHeading: t("preview.piiHeading"),
          piiSection: t("preview.piiSection"),
          piiKindLabels: {
            personnummer: t("pii.kindLabel.personnummer"),
            samordningsnummer: t("pii.kindLabel.samordningsnummer"),
            email: t("pii.kindLabel.email"),
          },
        },
      }}
      pagination={{
        hasPrev: page > 1,
        hasNext: page < Math.max(Math.ceil(total / pageSize), 1),
        prevHref: hrefFor(page - 1),
        nextHref: hrefFor(page + 1),
      }}
      fileFilter={fileFilter}
      piiFilter={piiFilter}
    />
  );
}
