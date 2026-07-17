"use client";

import * as React from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { ArrowUpRight, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { useRouter, Link } from "@/i18n/navigation";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataTable } from "@/components/ui/data-table";
import { BulkActionBar, type BulkAction } from "@/app/[locale]/(app)/_components/bulk-action-bar";
import {
  syncGrantProvisioningAction,
  syncGrantsProvisioningAction,
} from "@/app/actions/provisioning";
import type { ServiceRef } from "@/lib/services/relations";
import { ServiceChip } from "@/app/[locale]/(app)/_components/service-refs";

/**
 * A normalized provisioned-grant row, built by each integration page from its
 * `grant_target_binding` records + drift state. OpenWebUI maps a model to the
 * primary slot; Eneo maps a space (primary) + assistant (secondary). The shared
 * shape keeps the OWUI/Eneo tables identical. Service-owned rows lead with the
 * service (the operator object); the grant is the technical detail. Sync (row
 * + bulk) dispatches through the service command for owned rows, so operation
 * errors and timestamps stay truthful.
 */
export type ProvisionedRow = {
  apiKeyId: string;
  grantName: string;
  grantRevoked: boolean;
  /** True when the grant's current state differs from what was last pushed. */
  stale: boolean;
  primaryLabel: string;
  primaryBadge?: string;
  secondaryLabel?: string;
  secondaryBadge?: string;
  endpoints: { slug: string; name: string }[];
  /** Owning service when the provisioned grant is a service channel. */
  service: ServiceRef | null;
};

/**
 * Table of the grants provisioned on a connection (DB-recorded, no live
 * downstream call). Each row shows the target, a sync-status badge, the backing
 * grant (linked to its detail page), the exposed endpoints, and a per-row sync.
 * Row multiselect drives a "Sync selected" bulk action (select-all + sync = sync
 * the whole connection). Re-push hits the downstream — an explicit operator act,
 * distinct from the instant page load.
 */
export function ProvisionedGrants({
  title,
  emptyText,
  primaryHeader,
  secondaryHeader,
  grantHeader,
  rows,
}: {
  title: string;
  emptyText: string;
  primaryHeader: string;
  /** Provided only by Eneo (the assistant column); omitted ⇒ no secondary column. */
  secondaryHeader?: string;
  grantHeader: string;
  rows: ProvisionedRow[];
}) {
  const t = useTranslations("Provisioned");
  const router = useRouter();
  const [selectedIds, setSelectedIds] = React.useState<string[]>([]);

  const columns = React.useMemo<ColumnDef<ProvisionedRow>[]>(() => {
    const cols: ColumnDef<ProvisionedRow>[] = [
      {
        id: "service",
        header: t("serviceHeader"),
        meta: { truncate: true, minWidth: "min-w-[10rem]" },
        cell: ({ row }) =>
          row.original.service ? (
            <ServiceChip service={row.original.service} anchor="channels" />
          ) : (
            <span className="text-muted-foreground text-[12px]">{t("serviceStandalone")}</span>
          ),
      },
      {
        id: "primary",
        header: primaryHeader,
        meta: { truncate: true },
        cell: ({ row }) => (
          <span className="flex items-center gap-2">
            <span className="truncate font-medium">{row.original.primaryLabel}</span>
            {row.original.primaryBadge ? (
              <Badge variant="soft" className="shrink-0 text-[10px]">
                {row.original.primaryBadge}
              </Badge>
            ) : null}
          </span>
        ),
      },
    ];
    if (secondaryHeader) {
      cols.push({
        id: "secondary",
        header: secondaryHeader,
        meta: { truncate: true },
        cell: ({ row }) =>
          row.original.secondaryLabel ? (
            <span className="flex items-center gap-2">
              <span className="text-muted-foreground truncate">{row.original.secondaryLabel}</span>
              {row.original.secondaryBadge ? (
                <Badge variant="soft" className="shrink-0 text-[10px]">
                  {row.original.secondaryBadge}
                </Badge>
              ) : null}
            </span>
          ) : (
            <span className="text-muted-foreground">—</span>
          ),
      });
    }
    cols.push(
      {
        id: "endpoints",
        header: t("endpointsHeader"),
        cell: ({ row }) => (
          <span className="flex flex-wrap gap-1">
            {row.original.endpoints.map((e) => (
              <Badge key={e.slug} variant="outline" className="font-mono text-[10px]">
                /mcp/{e.slug}
              </Badge>
            ))}
          </span>
        ),
      },
      {
        id: "grant",
        header: grantHeader,
        meta: { width: "w-44", truncate: true },
        cell: ({ row }) => (
          <Link
            href={`/api-keys/${row.original.apiKeyId}`}
            className={cn(
              "inline-flex items-center gap-1 font-medium hover:underline",
              row.original.grantRevoked && "text-muted-foreground line-through",
            )}
          >
            <span className="truncate">{row.original.grantName}</span>
            <ArrowUpRight className="size-3.5 shrink-0" />
          </Link>
        ),
      },
      {
        id: "status",
        header: t("statusHeader"),
        meta: { width: "w-36" },
        cell: ({ row }) => (
          <Badge variant={row.original.stale ? "warning" : "success"} className="text-[10px]">
            {row.original.stale ? t("statusStale") : t("statusSynced")}
          </Badge>
        ),
      },
      {
        id: "actions",
        header: () => <span className="sr-only">{t("actionsHeader")}</span>,
        meta: { width: "w-12", align: "right" },
        cell: ({ row }) => <RowSyncButton apiKeyId={row.original.apiKeyId} />,
      },
    );
    return cols;
  }, [primaryHeader, secondaryHeader, grantHeader, t]);

  const actions: BulkAction[] = [
    {
      id: "sync",
      label: t("syncSelected"),
      icon: <RefreshCw className="size-4" />,
      run: (ids) => syncGrantsProvisioningAction(ids),
    },
  ];

  return (
    <div className="flex flex-col gap-3">
      <div className="text-muted-foreground text-[11px] font-medium tracking-wide uppercase">
        {rows.length > 0 ? `${title} · ${rows.length}` : title}
      </div>
      {rows.length === 0 ? (
        <p className="text-muted-foreground text-[12px]">{emptyText}</p>
      ) : (
        <>
          <DataTable
            columns={columns}
            data={rows}
            getRowId={(r) => r.apiKeyId}
            selection={{
              selectedIds,
              onChange: setSelectedIds,
              ariaLabel: {
                header: t("selectAllAria"),
                row: (r) => t("selectRowAria", { name: r.grantName }),
              },
            }}
          />
          <BulkActionBar
            selectedIds={selectedIds}
            actions={actions}
            onClear={() => setSelectedIds([])}
            onDone={() => router.refresh()}
          />
        </>
      )}
    </div>
  );
}

/** Per-row "sync this grant" button with its own pending state. */
function RowSyncButton({ apiKeyId }: { apiKeyId: string }) {
  const t = useTranslations("Provisioned");
  const router = useRouter();
  const [busy, setBusy] = React.useState(false);

  async function onClick() {
    setBusy(true);
    try {
      await syncGrantProvisioningAction(apiKeyId);
      toast.success(t("toastRowSynced"));
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastRowFailed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={t("syncRow")}
      title={t("syncRow")}
      onClick={onClick}
      disabled={busy}
    >
      <RefreshCw className={busy ? "size-4 animate-spin" : "size-4"} />
    </Button>
  );
}
