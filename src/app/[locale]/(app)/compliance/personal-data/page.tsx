import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";

import { PageHeader } from "@/components/ui/page-header";
import { authorize } from "@/lib/auth/authz";
import { PII_KINDS, type PiiKind } from "@/lib/pii/kinds";
import { listOccurrencesForPiiValue, listPiiIdentifiers } from "@/lib/pii/register";
import { listPiiSafeValues } from "@/lib/pii/safe-list";
import { canonicalizePiiValue } from "@/lib/pii/scan";
import { ListPagination } from "@/app/[locale]/(app)/_components/list-pagination";
import { AddTrustedValueDialog } from "./_components/add-trusted-value-dialog";
import { OccurrencePanel, type OccurrenceCardView } from "./_components/occurrence-panel";
import {
  PersonalDataRegister,
  type FlaggedRowView,
  type TrustedRowView,
} from "./_components/personal-data-register";
import { RegisterFilters } from "./_components/register-filters";
import { documentDetailHref } from "./document-detail-href";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;
/** Occurrences shown inline under an expanded register row. */
const OCCURRENCES_PREVIEW_SIZE = 10;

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
  const status = firstParam(params.status) === "trusted" ? "trusted" : "flagged";
  const requestedPage = Math.max(Number.parseInt(firstParam(params.page), 10) || 1, 1);

  // Expanded row: which flagged identifier's occurrences are open (flagged tab only).
  const expandedKind = asKind(firstParam(params.vkind));
  const expandedRaw = firstParam(params.value);
  const expandedValue =
    status === "flagged" && expandedKind && expandedRaw
      ? canonicalizePiiValue(expandedKind, expandedRaw)
      : null;

  const flaggedActive = status === "flagged";
  const [flagged, safeValues, t, format] = await Promise.all([
    listPiiIdentifiers({
      status: "flagged",
      kind,
      search,
      // Only the active tab needs its page; the other call just yields the count.
      limit: flaggedActive ? PAGE_SIZE : 1,
      offset: flaggedActive ? (requestedPage - 1) * PAGE_SIZE : 0,
    }),
    listPiiSafeValues(),
    getTranslations("Compliance"),
    getFormatter(),
  ]);

  const searchLower = search?.toLowerCase();
  const trustedAll = safeValues.filter(
    (v) =>
      (!kind || v.kind === kind) && (!searchLower || v.value.toLowerCase().includes(searchLower)),
  );

  const occurrences =
    expandedKind && expandedValue
      ? await listOccurrencesForPiiValue(expandedKind, expandedValue, {
          limit: OCCURRENCES_PREVIEW_SIZE,
        })
      : null;

  // Preserve the register's filter state in every link this page builds.
  const baseParams = new URLSearchParams();
  if (kind) baseParams.set("kind", kind);
  if (search) baseParams.set("q", search);
  if (requestedPage > 1) baseParams.set("page", String(requestedPage));

  const base = "/compliance/personal-data";
  const withParams = (p: URLSearchParams) => (p.toString() ? `${base}?${p.toString()}` : base);
  const collapseHref = withParams(baseParams);

  // Tab links drop pagination + expansion; only kind/search carry over.
  const filterParams = new URLSearchParams();
  if (kind) filterParams.set("kind", kind);
  if (search) filterParams.set("q", search);
  const flaggedHref = withParams(filterParams);
  const trustedParams = new URLSearchParams(filterParams);
  trustedParams.set("status", "trusted");
  const trustedHref = withParams(trustedParams);

  const flaggedRows: FlaggedRowView[] = flaggedActive
    ? flagged.items.map((r) => {
        const expanded = r.kind === expandedKind && r.value === expandedValue;
        const expandParams = new URLSearchParams(baseParams);
        expandParams.set("vkind", r.kind);
        expandParams.set("value", r.value);
        return {
          kind: r.kind,
          value: r.value,
          documentCount: r.documentCount,
          toggleHref: expanded ? collapseHref : withParams(expandParams),
          expanded,
        };
      })
    : [];

  const trustedRows: TrustedRowView[] = flaggedActive
    ? []
    : trustedAll.map((r) => ({ id: r.id, kind: r.kind, value: r.value }));

  const occurrenceRows: OccurrenceCardView[] = (occurrences?.items ?? []).map((o) => ({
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

  const allOccurrencesParams = new URLSearchParams();
  if (expandedKind && expandedValue) {
    allOccurrencesParams.set("kind", expandedKind);
    allOccurrencesParams.set("value", expandedValue);
  }

  const pageCount = Math.max(1, Math.ceil(flagged.total / PAGE_SIZE));

  return (
    <div className="grid gap-6">
      <PageHeader
        title={t("title")}
        subtitle={t("subtitle")}
        action={canManage ? <AddTrustedValueDialog /> : undefined}
      />

      <section className="grid gap-3">
        <RegisterFilters kind={kind ?? null} search={search ?? null} />

        <PersonalDataRegister
          status={status}
          flaggedRows={flaggedRows}
          trustedRows={trustedRows}
          flaggedCount={flagged.total}
          trustedCount={trustedAll.length}
          canManage={canManage}
          flaggedHref={flaggedHref}
          trustedHref={trustedHref}
          expandedContent={
            occurrences ? (
              <OccurrencePanel
                rows={occurrenceRows}
                total={occurrences.total}
                allOccurrencesHref={`/compliance/personal-data/documents?${allOccurrencesParams.toString()}`}
              />
            ) : undefined
          }
        />

        {flaggedActive ? (
          <ListPagination
            pathname={base}
            searchParams={filterParams}
            currentPage={Math.min(requestedPage, pageCount)}
            pageCount={pageCount}
            labels={{
              previous: t("pagination.previous"),
              next: t("pagination.next"),
              page: (page) => t("pagination.page", { page }),
            }}
          />
        ) : null}
      </section>
    </div>
  );
}
