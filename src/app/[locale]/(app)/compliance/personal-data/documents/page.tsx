import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";

import { Badge } from "@/components/ui/badge";
import { PageHeader } from "@/components/ui/page-header";
import { authorize } from "@/lib/auth/authz";
import { PII_KINDS, type PiiKind } from "@/lib/pii/kinds";
import { listOccurrencesForPiiValue } from "@/lib/pii/register";
import { canonicalizePiiValue } from "@/lib/pii/scan";
import { ListPagination } from "@/app/[locale]/(app)/_components/list-pagination";
import { OccurrenceCard, type OccurrenceCardView } from "../_components/occurrence-panel";
import { documentDetailHref } from "../document-detail-href";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 25;

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function firstParam(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Compliance");
  return { title: t("documentsPage.metaTitle") };
}

export default async function IdentifierOccurrencesPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  const { ability } = await authorize();
  if (!ability.can("read", "Source")) throw new Error("forbidden");

  const params = await searchParams;
  const kindParam = firstParam(params.kind);
  const kind = (PII_KINDS as readonly string[]).includes(kindParam)
    ? (kindParam as PiiKind)
    : undefined;
  const rawValue = firstParam(params.value);
  if (!kind || !rawValue) notFound();
  const value = canonicalizePiiValue(kind, rawValue);
  if (!value) notFound();
  const requestedPage = Math.max(Number.parseInt(firstParam(params.page), 10) || 1, 1);

  const [{ items, total }, t, format] = await Promise.all([
    listOccurrencesForPiiValue(kind, value, {
      limit: PAGE_SIZE,
      offset: (requestedPage - 1) * PAGE_SIZE,
    }),
    getTranslations("Compliance"),
    getFormatter(),
  ]);

  const rows: OccurrenceCardView[] = items.map((o) => ({
    id: o.id,
    title: o.title,
    docKind: o.kind,
    collectionName: o.collectionName,
    updatedAt: format.dateTime(o.updatedAt, { dateStyle: "medium" }),
    externalUri: o.uri,
    detailHref: documentDetailHref(o),
    snippet: o.snippet,
    sectionLabel: o.sectionLabel,
  }));

  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const baseParams = new URLSearchParams({ kind, value });

  return (
    <div className="grid gap-6">
      <PageHeader
        backHref="/compliance/personal-data"
        backLabel={t("documentsPage.back")}
        title={<span className="font-mono">{value}</span>}
        subtitle={
          <span className="inline-flex items-center gap-2">
            <Badge variant="secondary" className="text-[10px]">
              {t(`kinds.${kind}`)}
            </Badge>
            {t("occurrences.heading", { count: total })}
          </span>
        }
      />

      <div className="grid gap-2.5">
        {rows.map((row) => (
          <OccurrenceCard key={row.id} row={row} />
        ))}
      </div>

      <ListPagination
        pathname="/compliance/personal-data/documents"
        searchParams={baseParams}
        currentPage={Math.min(requestedPage, pageCount)}
        pageCount={pageCount}
        labels={{
          previous: t("pagination.previous"),
          next: t("pagination.next"),
          page: (page) => t("pagination.page", { page }),
        }}
      />
    </div>
  );
}
