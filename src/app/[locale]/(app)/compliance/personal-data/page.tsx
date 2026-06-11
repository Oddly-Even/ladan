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
import {
  IdentifierDocumentsCard,
  type IdentifierDocumentView,
} from "./_components/identifier-documents-card";
import { SafeValuesCard, type SafeValueRowView } from "./_components/safe-values-card";
import { RegisterFilters } from "./_components/register-filters";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;
const DOCS_PAGE_SIZE = 25;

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

  // Drill-down selection: which documents contain one identifier.
  const selectedKind = asKind(firstParam(params.vkind));
  const selectedRaw = firstParam(params.value);
  const selectedValue =
    selectedKind && selectedRaw ? canonicalizePiiValue(selectedKind, selectedRaw) : null;
  const docsPage = Math.max(Number.parseInt(firstParam(params.dpage), 10) || 1, 1);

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
    selectedKind && selectedValue
      ? await listDocumentsForPiiValue(selectedKind, selectedValue, {
          limit: DOCS_PAGE_SIZE,
          offset: (docsPage - 1) * DOCS_PAGE_SIZE,
        })
      : null;

  // Preserve the register's filter state in every link this page builds.
  const baseParams = new URLSearchParams();
  if (kind) baseParams.set("kind", kind);
  if (search) baseParams.set("q", search);
  if (requestedPage > 1) baseParams.set("page", String(requestedPage));

  const rows: IdentifierRowView[] = items.map((r) => {
    const docParams = new URLSearchParams(baseParams);
    docParams.set("vkind", r.kind);
    docParams.set("value", r.value);
    return {
      kind: r.kind,
      value: r.value,
      documentCount: r.documentCount,
      safeId: r.safeId,
      safeComment: r.safeComment,
      documentsHref: `/compliance/personal-data?${docParams.toString()}`,
      selected: r.kind === selectedKind && r.value === selectedValue,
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
    detailHref:
      d.crawlSourceId !== null
        ? `/crawls/${d.crawlSourceId}`
        : d.dataSourceKind === "push"
          ? `/sources/push/${d.dataSourceId}`
          : `/collections/${d.collectionSlug}`,
  }));

  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const docsPageCount = documents ? Math.max(1, Math.ceil(documents.total / DOCS_PAGE_SIZE)) : 1;

  // The documents pagination must keep the selection; the register pagination
  // must drop it (a different page no longer shows the selected row).
  const docsParams = new URLSearchParams(baseParams);
  if (selectedKind && selectedValue) {
    docsParams.set("vkind", selectedKind);
    docsParams.set("value", selectedValue);
  }

  const selectionClearHref = baseParams.toString()
    ? `/compliance/personal-data?${baseParams.toString()}`
    : "/compliance/personal-data";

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
            <IdentifiersTable rows={rows} canManage={canManage} />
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

      {documents && selectedKind && selectedValue ? (
        <IdentifierDocumentsCard
          kind={selectedKind}
          value={selectedValue}
          total={documents.total}
          rows={documentRows}
          clearHref={selectionClearHref}
          pagination={{
            currentPage: Math.min(docsPage, docsPageCount),
            pageCount: docsPageCount,
            // The drill-down paginates on `dpage` so it composes with the
            // register's own `page` param.
            hrefFor: (page: number) => {
              const p = new URLSearchParams(docsParams);
              p.delete("dpage");
              if (page > 1) p.set("dpage", String(page));
              return `/compliance/personal-data?${p.toString()}`;
            },
            labels: {
              previous: t("pagination.previous"),
              next: t("pagination.next"),
              page: (page: number) => t("pagination.page", { page }),
            },
          }}
        />
      ) : null}

      <SafeValuesCard rows={safeRows} canManage={canManage} />
    </div>
  );
}
