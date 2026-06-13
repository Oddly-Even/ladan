"use client";

import { useFormatter, useNow, useTranslations } from "next-intl";
import type { ColumnDef } from "@tanstack/react-table";

import { Link } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { DataTable, type DataTableSelection } from "@/components/ui/data-table";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { formatCost } from "@/lib/format";
import type { GrantCostByCurrency } from "@/lib/usage/summary";
import type { ApiKeyListRow } from "./api-key-row";

/**
 * Table row for the grants list. `section` carries the grouped view's section
 * metadata (stamped on every row of a grouped page, null in the flat view);
 * the table derives section-header boundaries by comparing adjacent keys.
 * `cost30d` is this grant's trailing-30-day serving cost per currency.
 */
export type ApiKeyTableRow = ApiKeyListRow & {
  section: { key: string; label: string; count: number } | null;
  cost30d: GrantCostByCurrency;
};

/**
 * Grants list on the shared DataTable. Search / filters / grouping live in the
 * `ListFilterControls` toolbar (URL-driven, applied server-side), so this
 * component just renders the already-filtered page of rows. Columns are not
 * sortable — client sort would scramble the grouped view's contiguous sections.
 */
export function ApiKeysTable({
  rows,
  selection,
}: {
  rows: ApiKeyTableRow[];
  selection?: DataTableSelection<ApiKeyTableRow>;
}) {
  const t = useTranslations("ApiKeys");
  const fmt = useFormatter();
  // Client components have no request-time "now" — pass one explicitly so
  // relativeTime is deterministic (and doesn't warn about the env fallback).
  const now = useNow();

  const columns: ColumnDef<ApiKeyTableRow>[] = [
    {
      id: "name",
      header: t("columns.name"),
      cell: ({ row }) => {
        const k = row.original;
        return (
          <span className="flex min-w-0 items-center gap-2">
            <Link
              href={`/api-keys/${k.id}`}
              title={k.name}
              className="text-foreground hover:text-brand truncate text-sm font-medium tracking-[-0.005em] underline-offset-4 hover:underline"
            >
              {k.name}
            </Link>
            {k.tags.map((tag) => (
              <Badge key={tag.key} variant="tag" className="text-[10px]">
                {tag.label}
              </Badge>
            ))}
          </span>
        );
      },
      meta: { truncate: true },
    },
    {
      id: "token",
      header: t("columns.token"),
      cell: ({ row }) => (
        <span className="text-muted-foreground font-mono text-[12px]">
          {t("list.preview", { token: row.original.tokenPreview })}
        </span>
      ),
      meta: { width: "w-36", truncate: true },
    },
    {
      id: "scope",
      header: t("columns.scope"),
      cell: ({ row }) => <ScopeBadges row={row.original} />,
      meta: { width: "w-64" },
    },
    {
      id: "status",
      header: t("columns.status"),
      cell: ({ row }) =>
        row.original.revoked ? (
          <Badge variant="secondary">{t("list.revoked")}</Badge>
        ) : (
          <Badge variant="outline">{t("list.statusActive")}</Badge>
        ),
      meta: { width: "w-24" },
    },
    {
      id: "created",
      header: t("columns.created"),
      cell: ({ row }) => (
        <span className="text-muted-foreground text-[12px]">
          {fmt.dateTime(new Date(row.original.createdAt), { dateStyle: "short" })}
        </span>
      ),
      meta: { width: "w-28" },
    },
    {
      id: "lastUsed",
      header: t("columns.lastUsed"),
      cell: ({ row }) => (
        <span className="text-muted-foreground text-[12px]">
          {row.original.lastUsedAt
            ? fmt.relativeTime(new Date(row.original.lastUsedAt), now)
            : t("list.lastUsedNever")}
        </span>
      ),
      meta: { width: "w-32" },
    },
    {
      id: "cost30d",
      header: t("columns.cost30d"),
      cell: ({ row }) => (
        <span className="text-muted-foreground font-mono text-[12px] tabular-nums">
          {row.original.cost30d.length > 0
            ? row.original.cost30d.map((c) => formatCost(c.costTotal, c.currency, fmt)).join(" · ")
            : "—"}
        </span>
      ),
      meta: { width: "w-28" },
    },
  ];

  return (
    <DataTable
      columns={columns}
      data={rows}
      getRowId={(r) => r.id}
      selection={selection}
      groupHeader={(row, index) =>
        row.section && row.section.key !== rows[index - 1]?.section?.key ? (
          <span className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-[13px] font-medium">
              {row.section.label}
            </span>
            <Badge variant="soft" className="font-mono text-[11px]">
              {row.section.count}
            </Badge>
          </span>
        ) : null
      }
      aria-label={t("page.title")}
    />
  );
}

/** How many scope badges render inline before the rest collapse into "+N". */
const SCOPE_BADGE_CAP = 2;

/**
 * The grant's scope badge cluster, capped to one line: the first two badges
 * inline, the rest behind a clickable "+N" popover so a wide scope can't wrap
 * the row.
 */
function ScopeBadges({ row }: { row: ApiKeyTableRow }) {
  const t = useTranslations("ApiKeys");

  const labels = [
    ...row.surfaces.map((s) => t(`list.surface.${s}`)),
    ...(row.capabilityCount !== null
      ? [t("scope.capabilitiesCount", { count: row.capabilityCount })]
      : []),
    ...(row.collectionCount > 0
      ? [t("scope.collectionsCount", { count: row.collectionCount })]
      : []),
  ];
  const shown = labels.slice(0, SCOPE_BADGE_CAP);
  const hidden = labels.slice(SCOPE_BADGE_CAP);

  return (
    <span className="flex items-center gap-1">
      {shown.map((label) => (
        <Badge key={label} variant="soft" className="font-mono text-[10px]">
          {label}
        </Badge>
      ))}
      {hidden.length > 0 ? (
        <Popover>
          <PopoverTrigger
            aria-label={t("list.scopeMoreAria", { count: hidden.length })}
            className="focus-visible:ring-brand-ring rounded-full outline-none focus-visible:ring-2"
          >
            <Badge variant="outline" className="cursor-pointer font-mono text-[10px]">
              {t("list.scopeMore", { count: hidden.length })}
            </Badge>
          </PopoverTrigger>
          <PopoverContent side="top" className="flex w-auto max-w-72 flex-wrap gap-1 p-2">
            {hidden.map((label) => (
              <Badge key={label} variant="soft" className="font-mono text-[10px]">
                {label}
              </Badge>
            ))}
          </PopoverContent>
        </Popover>
      ) : null}
    </span>
  );
}
