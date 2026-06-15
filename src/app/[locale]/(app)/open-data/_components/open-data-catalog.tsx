"use client";

import { useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import type { ColumnDef } from "@tanstack/react-table";
import { ArrowUpRight, Database, Globe, Landmark, Rss, Table2 } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataTable } from "@/components/ui/data-table";
import { StatusBadge } from "@/components/ui/status-badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Link } from "@/i18n/navigation";
import type { CatalogSector, DatasetProviderId } from "@/lib/source-catalog";
import { DatasetSourceRow } from "@/app/[locale]/(app)/collections/[slug]/dataset-source-card";
import { InstallEntryDialog, type InstallTarget } from "./install-entry-dialog";

/** Serializable catalog entry for the gallery (the full entries stay server-side). */
export type GalleryEntry = {
  id: string;
  kind: "feed" | "crawl" | "dataset" | "eservice" | "dataportal";
  provider: string;
  label: string;
  description: string;
  sectors: CatalogSector[];
  /** Dataset entries only — keys the install dialog's parameter section. */
  providerId?: DatasetProviderId;
};

/** An installed source nested under its catalog entry. */
export type InstalledItem =
  | {
      type: "crawl";
      id: string;
      label: string;
      url: string;
      paused: boolean;
      collection: { slug: string; name: string } | null;
    }
  | {
      type: "dataset";
      id: string;
      name: string;
      paused: boolean;
      nextRefreshAt: string | null;
      refreshIntervalMinutes: number | null;
      collectionSlug: string;
    };

const KIND_ICON = {
  feed: Rss,
  crawl: Globe,
  dataset: Table2,
  eservice: Landmark,
  dataportal: Database,
} as const;

/**
 * The källkatalog storefront as a standard DataTable: provider section rows
 * via `groupHeader`, one row per entry — the same list paradigm as every
 * other operator table. The active-count chip opens a dialog listing that
 * entry's installed sources (keeps the table height stable). Filtering
 * happens server-side via the URL-driven ListFilterControls on the page;
 * selecting an entry opens the minimal install dialog.
 */
export function OpenDataCatalog({
  entries,
  installed,
  collections,
}: {
  entries: GalleryEntry[];
  installed: Record<string, InstalledItem[]>;
  collections: { slug: string; name: string }[];
}) {
  const t = useTranslations("OpenData.gallery");
  const [target, setTarget] = useState<InstallTarget | null>(null);
  const [activeEntry, setActiveEntry] = useState<GalleryEntry | null>(null);

  // Re-flatten in provider order (first-seen) so groupHeader sections stay
  // contiguous regardless of the incoming entry order.
  const rows = useMemo(() => {
    const byProvider = new Map<string, GalleryEntry[]>();
    for (const entry of entries) {
      const list = byProvider.get(entry.provider) ?? [];
      list.push(entry);
      byProvider.set(entry.provider, list);
    }
    return [...byProvider.values()].flat();
  }, [entries]);

  const columns: ColumnDef<GalleryEntry, unknown>[] = [
    {
      id: "name",
      header: t("columns.name"),
      cell: ({ row }) => {
        const entry = row.original;
        const Icon = KIND_ICON[entry.kind];
        return (
          <div className="flex min-w-0 items-center gap-3">
            {/* 34px type-icon badge for fast source-kind scanning (design `.cat__ico`). */}
            <span className="bg-surface-2 border-border-soft text-muted-foreground flex size-[34px] shrink-0 items-center justify-center rounded-md border">
              <Icon className="size-[17px]" strokeWidth={1.75} />
            </span>
            <div className="min-w-0">
              <div className="truncate text-sm font-medium">{entry.label}</div>
              <div className="text-muted-foreground truncate text-xs" title={entry.description}>
                {entry.description}
              </div>
            </div>
          </div>
        );
      },
    },
    {
      id: "active",
      header: t("columns.active"),
      meta: { width: "w-24", align: "right" },
      cell: ({ row }) => {
        const items = installed[row.original.id] ?? [];
        if (items.length === 0) {
          // Quiet faint dash — "nothing installed yet" reads as calm, not broken.
          return <span className="text-faint">—</span>;
        }
        // "N aktiv" via the shared StatusBadge — the same positive token as
        // "Aktiv" on the access list. The chip opens the manage dialog.
        return (
          <button
            type="button"
            onClick={() => setActiveEntry(row.original)}
            aria-haspopup="dialog"
            aria-label={t("activeCount", { count: items.length })}
            className="focus-visible:ring-brand-ring -my-1 inline-flex rounded-md outline-none focus-visible:ring-2"
          >
            <StatusBadge tone="positive" appearance="dot">
              {t("activeCount", { count: items.length })}
            </StatusBadge>
          </button>
        );
      },
    },
    {
      id: "actions",
      header: "",
      meta: { width: "w-28", align: "right" },
      cell: ({ row }) =>
        row.original.kind === "dataportal" ? (
          // The dataportal entry is a live search browser, not an install
          // preset — it gets its own subpage instead of the dialog.
          <Button
            size="sm"
            variant="outline"
            nativeButton={false}
            render={<Link href="/open-data/dataportal" />}
          >
            {t("browse")}
          </Button>
        ) : (installed[row.original.id]?.length ?? 0) > 0 ? (
          // Already installed — the action flips to "Hantera" (opens the manage
          // dialog) so the row's state is self-evident.
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setActiveEntry(row.original)}
          >
            {t("manage")}
          </Button>
        ) : (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() =>
              setTarget(
                row.original.kind === "eservice"
                  ? { mode: "eservice" }
                  : { mode: "entry", entry: row.original },
              )
            }
          >
            {t("add")}
          </Button>
        ),
    },
  ];

  return (
    <>
      <DataTable
        aria-label={t("heading")}
        columns={columns}
        data={rows}
        getRowId={(entry) => entry.id}
        emptyLabel={t("emptyFiltered")}
        groupHeader={(entry, index) =>
          index === 0 || rows[index - 1]?.provider !== entry.provider ? (
            <span className="text-muted-foreground text-[11px] tracking-wide uppercase">
              {entry.provider}
            </span>
          ) : null
        }
      />

      <ActiveSourcesDialog
        entry={activeEntry}
        items={activeEntry ? (installed[activeEntry.id] ?? []) : []}
        onClose={() => setActiveEntry(null)}
      />

      <InstallEntryDialog
        target={target}
        onClose={() => setTarget(null)}
        collections={collections}
      />
    </>
  );
}

/** The active sources installed from one catalog entry, listed in a dialog. */
function ActiveSourcesDialog({
  entry,
  items,
  onClose,
}: {
  entry: GalleryEntry | null;
  items: InstalledItem[];
  onClose: () => void;
}) {
  const t = useTranslations("OpenData.gallery");
  return (
    <Dialog open={entry !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-h-[calc(100dvh-4rem)] grid-rows-[auto_minmax(0,1fr)] sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{entry?.label}</DialogTitle>
          <DialogDescription>{t("activeCount", { count: items.length })}</DialogDescription>
        </DialogHeader>
        <div className="divide-border -mx-1 grid min-h-0 content-start divide-y overflow-y-auto px-1">
          {items.map((item) =>
            item.type === "dataset" ? (
              <div key={item.id} className="py-2">
                <DatasetSourceRow
                  source={{
                    id: item.id,
                    name: item.name,
                    paused: item.paused,
                    nextRefreshAt: item.nextRefreshAt,
                    refreshIntervalMinutes: item.refreshIntervalMinutes,
                  }}
                  collectionSlug={item.collectionSlug}
                />
              </div>
            ) : (
              <CrawlSourceRow key={item.id} item={item} />
            ),
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Compact nested row for a crawl-backed installed source (feed/crawl/e-service). */
function CrawlSourceRow({ item }: { item: Extract<InstalledItem, { type: "crawl" }> }) {
  const t = useTranslations("OpenData.installed");
  return (
    <div className="flex items-center justify-between gap-3 py-2">
      <div className="min-w-0">
        <Link
          href={`/crawls/${item.id}`}
          className="hover:text-brand text-sm font-medium underline-offset-4 hover:underline"
        >
          {item.label}
        </Link>
        <div className="text-muted-foreground flex flex-wrap items-center gap-x-2 font-mono text-[11px]">
          <span className="truncate">{item.url}</span>
          {item.collection ? (
            <>
              <span aria-hidden>·</span>
              <Link
                href={`/collections/${item.collection.slug}`}
                className="hover:text-foreground underline-offset-4 hover:underline"
              >
                {item.collection.name}
              </Link>
            </>
          ) : null}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {item.paused ? <Badge variant="outline">{t("paused")}</Badge> : null}
        <Link
          href={`/crawls/${item.id}`}
          aria-label={t("openSourceAria", { name: item.label })}
          className="text-muted-foreground hover:text-foreground"
        >
          <ArrowUpRight className="size-4" strokeWidth={1.75} />
        </Link>
      </div>
    </div>
  );
}
