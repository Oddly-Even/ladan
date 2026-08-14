import type { Metadata } from "next";
import { FlaskConical } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { requireCan } from "@/lib/auth/authz";
import { listEvalCollectionOptions, listEvalSets } from "@/lib/eval/store";
import { listEvalSetGrantOptions } from "@/lib/eval/arm-options";
import { mapServicesByGrantIds } from "@/lib/services/relations";
import { listServices } from "@/lib/services/store";
import { byDate, byNumber, byString, sortRows, thenBy, type SortOption } from "@/lib/sort";
import { ListFilterControls } from "@/app/[locale]/(app)/_components/list-filter-controls";
import { ListPagination } from "@/app/[locale]/(app)/_components/list-pagination";
import { NewEvalSetDialog } from "./new-eval-set-dialog";
import { EvalSetsTable, type EvalSetRowView } from "./eval-sets-table";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 25;

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function firstParam(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

function positiveInt(value: string, fallback = 1): number {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

const DEFAULT_SORT = "newest";
const SORT_VALUES = new Set(["newest", "nameAsc", "questions", "runs"]);
const SORT_OPTIONS: SortOption<EvalSetRowView>[] = [
  {
    value: "newest",
    compare: thenBy(
      byDate((r) => r.createdAt, "desc"),
      byString((r) => r.id),
    ),
  },
  {
    value: "nameAsc",
    compare: thenBy(
      byString((r) => r.name),
      byString((r) => r.id),
    ),
  },
  {
    value: "questions",
    compare: thenBy(
      byNumber((r) => r.questionCount, "desc"),
      byString((r) => r.id),
    ),
  },
  {
    value: "runs",
    compare: thenBy(
      byNumber((r) => r.runCount, "desc"),
      byString((r) => r.id),
    ),
  },
];

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Evaluations.index");
  return { title: t("metaTitle") };
}

export default async function EvaluationsPage({ searchParams }: { searchParams: SearchParams }) {
  await requireCan("manage", "Evaluation");
  const params = await searchParams;
  const [sets, collections, grants, services, t, tSort, tCommon] = await Promise.all([
    listEvalSets(),
    listEvalCollectionOptions(),
    listEvalSetGrantOptions(),
    listServices(),
    getTranslations("Evaluations.index"),
    getTranslations("Sort"),
    getTranslations("Common"),
  ]);

  // Service attribution via the set's origin grant (a channel grant belongs to
  // exactly one service). Manually-scoped sets have none — shown unattributed.
  const serviceByGrant = await mapServicesByGrantIds(
    sets.flatMap((s) => (s.originGrantId ? [s.originGrantId] : [])),
  );

  const allRows: EvalSetRowView[] = sets.map((s) => ({
    id: s.id,
    name: s.name,
    collectionNames: s.collections.map((c) => c.name),
    service: (s.originGrantId ? serviceByGrant.get(s.originGrantId) : undefined) ?? null,
    questionCount: s.questionCount,
    runCount: s.runCount,
    createdAt: s.createdAt.toISOString(),
  }));

  // `?service=<slug>` — the shared evidence-filter convention.
  const serviceOptions = services.filter((s) => s.channelCount > 0);
  const serviceParam = firstParam(params.service);
  const serviceSlug = serviceOptions.some((s) => s.slug === serviceParam) ? serviceParam : "all";
  const serviceFilterOn = serviceSlug !== "all";

  // `?new=1` (optionally with `?service=`) deep-links the create dialog open,
  // pre-seeded — the service page's "Aldrig utvärderad" CTA lands here.
  const openNewDialog = firstParam(params.new) === "1" && collections.length > 0;

  const query = firstParam(params.q);
  const sortValue = SORT_VALUES.has(firstParam(params.sort))
    ? firstParam(params.sort)
    : DEFAULT_SORT;
  const normalizedQuery = query.trim().toLowerCase();
  const rows = sortRows(
    allRows.filter((r) => {
      if (serviceFilterOn && r.service?.slug !== serviceSlug) return false;
      if (!normalizedQuery) return true;
      return `${r.name} ${r.collectionNames.join(" ")}`.toLowerCase().includes(normalizedQuery);
    }),
    SORT_OPTIONS,
    sortValue,
    DEFAULT_SORT,
  );

  const requestedPage = positiveInt(firstParam(params.page));
  const pageCount = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const currentPage = Math.min(requestedPage, pageCount);
  const pageRows = rows.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  const paginationParams = new URLSearchParams();
  for (const key of ["q", "sort"] as const) {
    const value = firstParam(params[key]);
    if (value) paginationParams.set(key, value);
  }
  if (serviceFilterOn) paginationParams.set("service", serviceSlug);

  return (
    <div>
      <PageHeader
        title={t("title")}
        subtitle={t("subtitle")}
        action={
          <NewEvalSetDialog
            collections={collections}
            grants={grants}
            openButtonLabel={t("newSet")}
            defaultOpen={openNewDialog}
            defaultServiceSlug={serviceFilterOn ? serviceSlug : null}
          />
        }
      />

      {sets.length === 0 ? (
        <EmptyState
          icon={<FlaskConical className="size-5" strokeWidth={1.5} />}
          title={t("emptyTitle")}
          description={t("emptyDescription")}
        />
      ) : (
        <>
          <ListFilterControls
            query={query}
            searchLabel={t("filters.searchLabel")}
            searchPlaceholder={t("filters.searchPlaceholder")}
            resetLabel={t("filters.reset")}
            emptyLabel={tCommon("noMatches")}
            facetSearchPlaceholder={tCommon("filterSearchPlaceholder")}
            resultSummary={t("filters.results", { count: rows.length, total: allRows.length })}
            filters={
              serviceOptions.length > 0
                ? [
                    {
                      name: "service",
                      label: t("filters.service"),
                      value: serviceSlug,
                      options: [
                        { value: "all", label: t("filters.serviceAll") },
                        ...serviceOptions.map((s) => ({ value: s.slug, label: s.name })),
                      ],
                    },
                  ]
                : []
            }
            sort={{
              value: sortValue,
              label: tSort("label"),
              options: [
                { value: "newest", label: tSort("options.newest") },
                { value: "nameAsc", label: tSort("options.nameAsc") },
                { value: "questions", label: tSort("options.questions") },
                { value: "runs", label: tSort("options.runs") },
              ],
            }}
          />

          {rows.length > 0 ? (
            <EvalSetsTable rows={pageRows} />
          ) : (
            <EmptyState
              icon={<FlaskConical className="size-5" strokeWidth={1.5} />}
              title={t("filters.emptyTitle")}
              description={t("filters.emptyDescription")}
            />
          )}

          <ListPagination
            pathname="/evaluations"
            searchParams={paginationParams}
            currentPage={currentPage}
            pageCount={pageCount}
            labels={{
              previous: t("pagination.previous"),
              next: t("pagination.next"),
              page: (page) => t("pagination.page", { page }),
            }}
          />
        </>
      )}
    </div>
  );
}
