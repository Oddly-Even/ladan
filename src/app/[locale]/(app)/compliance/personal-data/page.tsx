import type { Metadata } from "next";
import { ShieldCheck } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";

import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { authorize } from "@/lib/auth/authz";
import { PII_KINDS, type PiiKind } from "@/lib/pii/kinds";
import { listDocumentsForPiiValue, listPiiIdentifiers } from "@/lib/pii/register";
import { listPiiSafeValues } from "@/lib/pii/safe-list";
import { canonicalizePiiValue } from "@/lib/pii/scan";
import { ListPagination } from "@/app/[locale]/(app)/_components/list-pagination";
import { IdentifiersTable, type IdentifierRowView } from "./_components/identifiers-table";
import { IdentifierDocumentsPanel } from "./_components/identifier-documents-panel";
import type { IdentifierDocumentView } from "./_components/identifier-documents-table";
import { SafeValuesCard, type SafeValueRowView } from "./_components/safe-values-card";
import { RegisterFilters } from "./_components/register-filters";
import { documentDetailHref } from "./document-detail-href";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;
/** Documents shown inline under an expanded register row. */
const DOCS_PREVIEW_SIZE = 10;

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function firstParam(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

function asKind(value: string): PiiKind | undefined {
  return (PII_KINDS as readonly string[]).includes(value) ? (value as PiiKind) : undefined;
}

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Compliance");
  return { title: t("metaTitle") };
}

export default async function PersonalDataPage({ searchParams }: { searchParams: SearchParams }) {
  const { ability } = await authorize();
  if (!ability.can("read", "Source")) throw new Error("forbidden");
  const canManage = ability.can("manage", "Source");

  const params = await searchParams;
  const kind = asKind(firstParam(params.kind));
  const search = firstParam(params.q).trim() || undefined;
  const requestedPage = Math.max(Number.parseInt(firstParam(params.page), 10) || 1, 1);

  // Expanded row: which identifier's documents preview is open.
  const expandedKind = asKind(firstParam(params.vkind));
  const expandedRaw = firstParam(params.value);
  const expandedValue =
    expandedKind && expandedRaw ? canonicalizePiiValue(expandedKind, expandedRaw) : null;

  const [{ items, total }, safeValues, t, format] = await Promise.all([
    listPiiIdentifiers({
      kind,
      search,
      limit: PAGE_SIZE,
      offset: (requestedPage - 1) * PAGE_SIZE,
    }),
    listPiiSafeValues(),
    getTranslations("Compliance"),
    getFormatter(),
  ]);

  const documents =
    expandedKind && expandedValue
      ? await listDocumentsForPiiValue(expandedKind, expandedValue, {
          limit: DOCS_PREVIEW_SIZE,
        })
      : null;

  // Preserve the register's filter state in every link this page builds.
  const baseParams = new URLSearchParams();
  if (kind) baseParams.set("kind", kind);
  if (search) baseParams.set("q", search);
  if (requestedPage > 1) baseParams.set("page", String(requestedPage));

  const collapseHref = baseParams.toString()
    ? `/compliance/personal-data?${baseParams.toString()}`
    : "/compliance/personal-data";

  const rows: IdentifierRowView[] = items.map((r) => {
    const expanded = r.kind === expandedKind && r.value === expandedValue;
    const expandParams = new URLSearchParams(baseParams);
    expandParams.set("vkind", r.kind);
    expandParams.set("value", r.value);
    return {
      kind: r.kind,
      value: r.value,
      documentCount: r.documentCount,
      safeId: r.safeId,
      safeComment: r.safeComment,
      toggleHref: expanded ? collapseHref : `/compliance/personal-data?${expandParams.toString()}`,
      expanded,
    };
  });

  const safeRows: SafeValueRowView[] = safeValues.map((r) => ({
    id: r.id,
    kind: r.kind,
    value: r.value,
    comment: r.comment,
    createdAt: format.dateTime(r.createdAt, { dateStyle: "medium" }),
  }));

  const documentRows: IdentifierDocumentView[] = (documents?.items ?? []).map((d) => ({
    id: d.id,
    title: d.title,
    uri: d.uri,
    docKind: d.kind,
    collectionName: d.collectionName,
    updatedAt: format.dateTime(d.updatedAt, { dateStyle: "medium" }),
    detailHref: documentDetailHref(d),
  }));

  const allDocumentsParams = new URLSearchParams();
  if (expandedKind && expandedValue) {
    allDocumentsParams.set("kind", expandedKind);
    allDocumentsParams.set("value", expandedValue);
  }

  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="grid gap-6">
      <PageHeader title={t("title")} subtitle={t("subtitle")} />

      <section className="grid gap-3">
        <RegisterFilters kind={kind ?? null} search={search ?? null} />
        {rows.length === 0 ? (
          <EmptyState
            icon={<ShieldCheck className="size-5" strokeWidth={1.5} />}
            title={t("emptyTitle")}
            description={t("emptyDescription")}
          />
        ) : (
          <>
            <IdentifiersTable
              rows={rows}
              canManage={canManage}
              expandedContent={
                documents ? (
                  <IdentifierDocumentsPanel
                    rows={documentRows}
                    total={documents.total}
                    allDocumentsHref={`/compliance/personal-data/documents?${allDocumentsParams.toString()}`}
                  />
                ) : undefined
              }
            />
            <ListPagination
              pathname="/compliance/personal-data"
              searchParams={new URLSearchParams([...baseParams].filter(([key]) => key !== "page"))}
              currentPage={Math.min(requestedPage, pageCount)}
              pageCount={pageCount}
              labels={{
                previous: t("pagination.previous"),
                next: t("pagination.next"),
                page: (page) => t("pagination.page", { page }),
              }}
            />
          </>
        )}
      </section>

      <SafeValuesCard rows={safeRows} canManage={canManage} />
    </div>
  );
}
