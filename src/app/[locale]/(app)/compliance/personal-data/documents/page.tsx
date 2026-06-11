import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";

import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { authorize } from "@/lib/auth/authz";
import { PII_KINDS, type PiiKind } from "@/lib/pii/kinds";
import { listDocumentsForPiiValue } from "@/lib/pii/register";
import { canonicalizePiiValue } from "@/lib/pii/scan";
import { ListPagination } from "@/app/[locale]/(app)/_components/list-pagination";
import {
  IdentifierDocumentsTable,
  type IdentifierDocumentView,
} from "../_components/identifier-documents-table";
import { documentDetailHref } from "../document-detail-href";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function firstParam(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Compliance");
  return { title: t("documentsPage.metaTitle") };
}

export default async function IdentifierDocumentsPage({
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
    listDocumentsForPiiValue(kind, value, {
      limit: PAGE_SIZE,
      offset: (requestedPage - 1) * PAGE_SIZE,
    }),
    getTranslations("Compliance"),
    getFormatter(),
  ]);

  const rows: IdentifierDocumentView[] = items.map((d) => ({
    id: d.id,
    title: d.title,
    uri: d.uri,
    docKind: d.kind,
    collectionName: d.collectionName,
    updatedAt: format.dateTime(d.updatedAt, { dateStyle: "medium" }),
    detailHref: documentDetailHref(d),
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
            {t("documents.count", { count: total })}
          </span>
        }
      />

      <Card className="overflow-hidden p-0">
        <IdentifierDocumentsTable rows={rows} />
      </Card>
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
