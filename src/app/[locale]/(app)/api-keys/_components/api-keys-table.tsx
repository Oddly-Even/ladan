"use client";

import * as React from "react";
import { useFormatter, useNow, useTranslations } from "next-intl";
import { Check, Copy, Plug } from "lucide-react";
import { toast } from "sonner";
import type { ColumnDef } from "@tanstack/react-table";

import { cn } from "@/lib/utils";
import { Link } from "@/i18n/navigation";
import { ActorLabel, type ActorLabelData } from "@/components/ui/actor-label";
import { Badge } from "@/components/ui/badge";
import { DataTable, type DataTableSelection } from "@/components/ui/data-table";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { StatusBadge } from "@/components/ui/status-badge";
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
  /** Resolved creator (from the audit log), or null when unknown. */
  createdBy: ActorLabelData | null;
  createdByIsSelf: boolean;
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
  const tCommon = useTranslations("Common");
  const fmt = useFormatter();
  // Client components have no request-time "now" — pass one explicitly so
  // relativeTime is deterministic (and doesn't warn about the env fallback).
  const now = useNow();
  const selectedIds = selection?.selectedIds;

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
      cell: ({ row }) => <TokenCell preview={row.original.tokenPreview} />,
      meta: { width: "w-28" },
    },
    {
      id: "scope",
      header: t("columns.scope"),
      cell: ({ row }) => <ScopeBadges row={row.original} />,
      // No fixed width: scope + integrations + name flex to absorb the row so
      // the fixed numeric columns never push the table past the card (the
      // reference uses minmax(…fr) here). Chips wrap inside whatever width it gets.
    },
    {
      id: "integrations",
      header: t("columns.integrations"),
      cell: ({ row }) => <IntegrationBadge binding={row.original.binding} />,
      meta: { truncate: true },
    },
    {
      id: "status",
      header: t("columns.status"),
      cell: ({ row }) =>
        row.original.revoked ? (
          <StatusBadge tone="negative">{t("list.revoked")}</StatusBadge>
        ) : (
          <StatusBadge tone="positive" appearance="dot">
            {t("list.statusActive")}
          </StatusBadge>
        ),
      meta: { width: "w-24" },
    },
    {
      id: "lastUsed",
      header: t("columns.lastUsed"),
      cell: ({ row }) => (
        <span
          className={cn(
            "text-[12px] tabular-nums",
            row.original.lastUsedAt ? "text-muted-foreground" : "text-muted-foreground/60",
          )}
        >
          {row.original.lastUsedAt
            ? fmt.relativeTime(new Date(row.original.lastUsedAt), now)
            : t("list.lastUsedNever")}
        </span>
      ),
      meta: { width: "w-36", align: "right" },
    },
    {
      id: "createdBy",
      header: tCommon("createdBy"),
      cell: ({ row }) =>
        row.original.createdBy ? (
          <ActorLabel
            actor={row.original.createdBy}
            isSelf={row.original.createdByIsSelf}
            compact
          />
        ) : (
          <span className="text-muted-foreground text-[12px]">—</span>
        ),
      meta: { width: "w-44", truncate: true, hideBelow: "xl" },
    },
    {
      id: "cost30d",
      header: t("columns.cost30d"),
      cell: ({ row }) => (
        <span className="text-muted-foreground font-mono text-[12px] tabular-nums">
          <CostAmounts amounts={row.original.cost30d} formatter={fmt} align="end" />
        </span>
      ),
      meta: { width: "w-36", align: "right" },
    },
  ];

  return (
    <DataTable
      columns={columns}
      data={rows}
      getRowId={(r) => r.id}
      selection={selection}
      // `group` powers the hover-revealed copy affordance; selected rows get a
      // faint brand tint so the bulk selection reads at a glance.
      rowClassName={(r) =>
        cn("group", selectedIds?.includes(r.id) && "bg-brand-muted/40 hover:bg-brand-muted/50")
      }
      groupHeader={(row, index) =>
        row.section && row.section.key !== rows[index - 1]?.section?.key ? (
          <span className="flex items-center gap-2.5">
            <span className="font-heading min-w-0 shrink-0 truncate text-[13px] font-semibold">
              {row.section.label}
            </span>
            <span className="text-muted-foreground bg-background border-border-subtle rounded-full border px-2 py-px font-mono text-[11px]">
              {row.section.count}
            </span>
            <span aria-hidden className="bg-border-subtle h-px flex-1" />
          </span>
        ) : null
      }
      aria-label={t("page.title")}
    />
  );
}

/**
 * Token preview with a hover-revealed copy affordance. The full bearer token is
 * only shown once at creation and is never in the list payload — this copies the
 * masked `lad_…last4` reference operators use to identify a grant, not a secret.
 */
function TokenCell({ preview }: { preview: string }) {
  const t = useTranslations("ApiKeys");
  const [copied, setCopied] = React.useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(preview);
      setCopied(true);
      toast.success(t("list.tokenRefCopied"));
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable (e.g. insecure origin) */
    }
  }

  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <span className="text-muted-foreground truncate font-mono text-[12px]">
        {t("list.preview", { token: preview })}
      </span>
      <button
        type="button"
        onClick={copy}
        aria-label={t("list.copyTokenRefAria")}
        className="border-border bg-background text-muted-foreground hover:border-border-strong hover:bg-surface-2 focus-visible:ring-brand-ring grid size-6 shrink-0 place-items-center rounded-md border opacity-0 transition-opacity outline-none group-hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2"
      >
        {copied ? (
          <Check className="size-3" aria-hidden />
        ) : (
          <Copy className="size-3" aria-hidden />
        )}
      </button>
    </span>
  );
}

/** How many scope badges render inline before the rest collapse into "+N". */
const SCOPE_BADGE_CAP = 2;

/**
 * The grant's scope badge cluster, capped to one line: it names what the grant
 * reaches — the collections (by name) and capabilities (by label) — with the
 * overflow behind a clickable "+N" popover that lists the actual names. Chips
 * show full names (no mid-word truncation); a fully unrestricted grant shows a
 * single "full access" badge. The MCP/REST surface is shown only as an exception
 * (a single-surface grant), since the common case (both surfaces) carries no
 * signal.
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
    // flex-wrap (not overflow-hidden) so chips stack onto a second line inside
    // the narrow column instead of clipping; min-w-0 lets the cell shrink, and
    // the always-rendered "+N" chip is never the element that gets cut off.
    <span className="flex min-w-0 flex-wrap items-center gap-1.5">
      {shown.map((label) => (
        <Badge
          key={label}
          variant="soft"
          className="rounded-[6px] px-2 font-mono text-[11px] whitespace-nowrap"
        >
          {label}
        </Badge>
      ))}
      {hidden.length > 0 ? (
        <Popover>
          <PopoverTrigger
            aria-label={t("list.scopeMoreAria", { count: hidden.length })}
            className="focus-visible:ring-brand-ring shrink-0 rounded-full outline-none focus-visible:ring-2"
          >
            <Badge
              variant="outline"
              className="bg-surface-2 text-muted-foreground border-border-subtle cursor-pointer rounded-[6px] px-2 font-mono text-[11px]"
            >
              {t("list.scopeMore", { count: hidden.length })}
            </Badge>
          </PopoverTrigger>
          <PopoverContent side="top" className="flex w-auto max-w-72 flex-wrap gap-1.5 p-2">
            {hidden.map((label) => (
              <Badge
                key={label}
                variant="soft"
                className="rounded-[6px] px-2 font-mono text-[11px]"
              >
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
 * exposed" signal. A provisioned grant renders the provider icon + name; an
 * unprovisioned grant is demoted to a quiet dash so the column reads as
 * "connected vs not" at a glance instead of repeating "Not provisioned". For
 * OpenWebUI the target is the model id; the Eneo target is an opaque id, so the
 * connection label stands in.
 */
function IntegrationBadge({ binding }: { binding: ApiKeyTableRow["binding"] }) {
  const t = useTranslations("ApiKeys");

  if (!binding) {
    return (
      <span className="text-muted-foreground/60 text-[13px]" title={t("integration.unprovisioned")}>
        <span className="sr-only">{t("integration.unprovisioned")}</span>
        <span aria-hidden>—</span>
      </span>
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
    <span className="flex min-w-0 items-center gap-2 overflow-hidden text-[13px]">
      <span className="border-border-subtle bg-surface-2 text-muted-foreground grid size-6 shrink-0 place-items-center rounded-md border">
        <Plug className="size-3" aria-hidden />
      </span>
      <span className="min-w-0 truncate">
        <span className="text-foreground font-medium">{typeLabel}</span>
        {showTarget ? <span className="text-muted-foreground"> · {target}</span> : null}
      </span>
    </span>
  );
}
