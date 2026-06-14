"use client";

import { useFormatter, useNow, useTranslations } from "next-intl";
import type { ColumnDef } from "@tanstack/react-table";

import { Link } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { DataTable, type DataTableSelection } from "@/components/ui/data-table";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { CostAmounts } from "@/components/cost-amounts";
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
      meta: { width: "w-24", truncate: true },
    },
    {
      id: "scope",
      header: t("columns.scope"),
      cell: ({ row }) => <ScopeBadges row={row.original} />,
      meta: { width: "w-44", truncate: true },
    },
    {
      id: "integrations",
      header: t("columns.integrations"),
      cell: ({ row }) => <IntegrationBadge binding={row.original.binding} />,
      meta: { width: "w-40", truncate: true },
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
      meta: { width: "w-20" },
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
          <CostAmounts amounts={row.original.cost30d} formatter={fmt} align="end" />
        </span>
      ),
      meta: { width: "w-24" },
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
 * The grant's scope badge cluster, capped to one line: it names what the grant
 * reaches — the collections (by name) and capabilities (by label) — with the
 * overflow behind a clickable "+N" popover that lists the actual names. A fully
 * unrestricted grant shows a single "full access" badge. The MCP/REST surface
 * is shown only as an exception (a single-surface grant), since the common case
 * (both surfaces) carries no signal.
 */
function ScopeBadges({ row }: { row: ApiKeyTableRow }) {
  const t = useTranslations("ApiKeys");

  const surfaceException =
    row.surfaces.length === 1
      ? t("list.surfaceOnly", { surface: t(`list.surface.${row.surfaces[0]}`) })
      : null;

  const isFullAccess = row.capabilities === null && row.collections.length === 0;
  // Inline chips use the SHORT capability label (a word, not the full
  // description) so the column stays compact; the popover keeps the same short
  // names. Collection names render verbatim (user content).
  const scopeLabels = isFullAccess
    ? [t("scope.fullAccess")]
    : [
        ...row.collections.map((c) => c.name),
        ...(row.capabilities ?? []).map((c) => t(`scope.capabilityShort.${c}`)),
      ];

  const labels = [...(surfaceException ? [surfaceException] : []), ...scopeLabels];
  const shown = labels.slice(0, SCOPE_BADGE_CAP);
  const hidden = labels.slice(SCOPE_BADGE_CAP);

  return (
    <span className="flex min-w-0 items-center gap-1 overflow-hidden">
      {shown.map((label) => (
        <Badge key={label} variant="soft" className="min-w-0 shrink text-[10px]">
          <span className="truncate">{label}</span>
        </Badge>
      ))}
      {hidden.length > 0 ? (
        <Popover>
          <PopoverTrigger
            aria-label={t("list.scopeMoreAria", { count: hidden.length })}
            className="focus-visible:ring-brand-ring shrink-0 rounded-full outline-none focus-visible:ring-2"
          >
            <Badge variant="outline" className="cursor-pointer font-mono text-[10px]">
              {t("list.scopeMore", { count: hidden.length })}
            </Badge>
          </PopoverTrigger>
          <PopoverContent side="top" className="flex w-auto max-w-72 flex-wrap gap-1 p-2">
            {hidden.map((label) => (
              <Badge key={label} variant="soft" className="text-[10px]">
                {label}
              </Badge>
            ))}
          </PopoverContent>
        </Popover>
      ) : null}
    </span>
  );
}

/**
 * The integration this grant is provisioned to — the real "where is this
 * exposed" signal. One binding per grant (or "not provisioned"). For OpenWebUI
 * the target is the model id; the Eneo target is an opaque id, so the
 * connection label stands in.
 */
function IntegrationBadge({ binding }: { binding: ApiKeyTableRow["binding"] }) {
  const t = useTranslations("ApiKeys");

  if (!binding) {
    return (
      <Badge variant="outline" className="text-muted-foreground text-[10px]">
        {t("integration.unprovisioned")}
      </Badge>
    );
  }

  const typeLabel = t(`integration.${binding.targetType}`);
  const target =
    binding.targetType === "openwebui"
      ? (binding.ref ?? binding.connectionLabel)
      : binding.connectionLabel;
  // Suppress the connection label when it just restates the integration name
  // (e.g. the default Eneo connection is itself named "Eneo" → "Eneo · Eneo").
  const showTarget = target && target.trim().toLowerCase() !== typeLabel.toLowerCase();

  return (
    <span className="flex min-w-0 items-center overflow-hidden">
      <Badge variant="soft" className="min-w-0 shrink text-[10px]">
        <span className="truncate">
          {typeLabel}
          {showTarget ? ` · ${target}` : ""}
        </span>
      </Badge>
    </span>
  );
}
