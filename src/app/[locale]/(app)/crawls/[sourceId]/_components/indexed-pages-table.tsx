import { getFormatter, getTranslations } from "next-intl/server";
import type { PageRow } from "@/lib/providers/types";
import { IndexedPagesTableClient, type SerializedLinkedFile } from "./indexed-pages-table-client";

export async function IndexedPagesTable({
  pages,
  total,
  page,
  pageSize,
  paginationHrefBase,
  paginationExtraParams,
  fileFilter,
  linkedFiles,
  pageStatuses,
}: {
  pages: PageRow[];
  total: number;
  page: number;
  pageSize: number;
  paginationHrefBase: string;
  paginationExtraParams?: Record<string, string | undefined>;
  fileFilter?: { active: boolean; clearHref: string };
  linkedFiles?: Record<string, SerializedLinkedFile[]>;
  pageStatuses?: Record<string, string>;
}) {
  const [t, format] = await Promise.all([getTranslations("Sources.indexedPages"), getFormatter()]);
  const statuses = pageStatuses ?? {};

  const serializedPages = pages.map((p) => ({
    id: p.id,
    url: p.url,
    title: p.title,
    status: statuses[p.url] ?? null,
    fetchedAt: format.dateTime(new Date(p.fetchedAt), {
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    }),
  }));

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
      pages={serializedPages}
      linkedFiles={formattedLinkedFiles}
      fileCountLabels={fileCountLabels}
      labels={{
        empty: t("empty"),
        emptyWithFiles: t("emptyWithFiles"),
        fileFilterActive: t("fileFilterActive"),
        clearFileFilter: t("clearFileFilter"),
        columnTitle: t("columnTitle"),
        columnUrl: t("columnUrl"),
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
          loading: t("preview.loading"),
          empty: t("preview.empty"),
          catalogHeading: t("preview.catalogHeading"),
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
        },
      }}
      pagination={{
        hasPrev: page > 1,
        hasNext: page < Math.max(Math.ceil(total / pageSize), 1),
        prevHref: hrefFor(page - 1),
        nextHref: hrefFor(page + 1),
      }}
      fileFilter={fileFilter}
    />
  );
}
