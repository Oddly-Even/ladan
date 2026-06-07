import type { Metadata } from "next";
import { FlaskConical } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { requireCan } from "@/lib/auth/authz";
import { listEmbeddingModelOptions, listEvalSets } from "@/lib/eval/store";
import { byDate, byNumber, byString, sortRows, thenBy, type SortOption } from "@/lib/sort";
import { ListFilterControls } from "@/app/[locale]/(app)/_components/list-filter-controls";
import { NewEvalSetDialog } from "./new-eval-set-dialog";
import { EvalSetsTable, type EvalSetRowView } from "./eval-sets-table";

export const dynamic = "force-dynamic";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function firstParam(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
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
  const [sets, embeddingModels, t, tSort, tCommon] = await Promise.all([
    listEvalSets(),
    listEmbeddingModelOptions(),
    getTranslations("Evaluations.index"),
    getTranslations("Sort"),
    getTranslations("Common"),
  ]);

  const allRows: EvalSetRowView[] = sets.map((s) => ({
    id: s.id,
    name: s.name,
    embeddingModelName: s.embeddingModelName,
    matchGrain: s.matchGrain,
    questionCount: s.questionCount,
    runCount: s.runCount,
    createdAt: s.createdAt.toISOString(),
  }));

  const query = firstParam(params.q);
  const sortValue = SORT_VALUES.has(firstParam(params.sort))
    ? firstParam(params.sort)
    : DEFAULT_SORT;
  const normalizedQuery = query.trim().toLowerCase();
  const rows = sortRows(
    allRows.filter((r) => {
      if (!normalizedQuery) return true;
      return `${r.name} ${r.embeddingModelName ?? ""}`.toLowerCase().includes(normalizedQuery);
    }),
    SORT_OPTIONS,
    sortValue,
    DEFAULT_SORT,
  );

  return (
    <div>
      <PageHeader
        title={t("title")}
        subtitle={t("subtitle")}
        action={
          <NewEvalSetDialog embeddingModels={embeddingModels} openButtonLabel={t("newSet")} />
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
            key={`${query}|${sortValue}`}
            query={query}
            searchLabel={t("filters.searchLabel")}
            searchPlaceholder={t("filters.searchPlaceholder")}
            resetLabel={t("filters.reset")}
            emptyLabel={tCommon("noMatches")}
            facetSearchPlaceholder={tCommon("filterSearchPlaceholder")}
            resultSummary={t("filters.results", { count: rows.length, total: allRows.length })}
            filters={[]}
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
            <EvalSetsTable rows={rows} />
          ) : (
            <EmptyState
              icon={<FlaskConical className="size-5" strokeWidth={1.5} />}
              title={t("filters.emptyTitle")}
              description={t("filters.emptyDescription")}
            />
          )}
        </>
      )}
    </div>
  );
}
