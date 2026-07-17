"use client";

import { useMemo, useState } from "react";
import { useFormatter, useNow, useTranslations } from "next-intl";
import { toast } from "sonner";
import type { ColumnDef } from "@tanstack/react-table";
import {
  ArrowUpRight,
  Database,
  Globe,
  Landmark,
  MoreHorizontal,
  Pencil,
  Plus,
  Rss,
  RotateCw,
  ShieldCheck,
  Table2,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataTable } from "@/components/ui/data-table";
import { StatusBadge } from "@/components/ui/status-badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Link, useRouter } from "@/i18n/navigation";
import { cn } from "@/lib/utils";
import type { CatalogSector, DatasetProviderId } from "@/lib/source-catalog";
import type { SourceStatus } from "@/lib/sources/source-status";
import {
  loadDatasetSourceForEditAction,
  pauseSourceAction,
  resumeSourceAction,
  setDatasetSourcePausedAction,
  triggerDatasetPullAction,
  triggerRunAction,
} from "@/app/actions/sources";
import {
  DatasetWizardDialog,
  SimpleInstallDialog,
  type EditDatasetTarget,
  type InstallTarget,
} from "./install-entry-dialog";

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

/** Trust/freshness fields the status panel renders for every installed source. */
type SourceStatusInfo = {
  documentCount: number;
  lastIndexedAt: string | null;
  status: SourceStatus;
  /** Cadence for NÄSTA KÖRNING — `autoRefresh=false` reads as "manuell". */
  autoRefresh: boolean;
  nextRefreshAt: string | null;
  refreshIntervalMinutes: number | null;
  tags: { key: string; label: string }[];
};

/** An installed source nested under its catalog entry. */
export type InstalledItem = SourceStatusInfo &
  (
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
        collectionSlug: string;
      }
  );

const KIND_ICON = {
  feed: Rss,
  crawl: Globe,
  dataset: Table2,
  eservice: Landmark,
  dataportal: Database,
} as const;

const ICON_BTN =
  "text-muted-foreground hover:text-foreground hover:bg-muted flex size-7 items-center justify-center rounded-md transition-colors disabled:pointer-events-none disabled:opacity-50";

/** Reindex one installed source through the kind-appropriate action. */
async function reindexItem(item: InstalledItem): Promise<void> {
  if (item.type === "dataset") {
    await triggerDatasetPullAction(item.id, item.collectionSlug);
  } else if (item.collection) {
    await triggerRunAction(item.collection.slug, item.id);
  }
}

/**
 * The källkatalog storefront as a standard DataTable. The active-count chip (and
 * the "Hantera" action) open a centered status modal listing that entry's
 * installed sources — each answers can-I-trust-it / is-it-fresh — from which the
 * operator can add another source or edit (datasets) in place. Selecting an
 * uninstalled entry opens the install dialog (a step wizard for datasets, a
 * single pane for feed/crawl/e-service).
 */
export function OpenDataCatalog({
  entries,
  installed,
  collections,
  defaultCollectionSlug,
  returnTo,
}: {
  entries: GalleryEntry[];
  installed: Record<string, InstalledItem[]>;
  collections: { slug: string; name: string }[];
  /** Preselected target space — set when a source picker linked here. */
  defaultCollectionSlug?: string;
  /** Where the done-step's "continue" action points back to. */
  returnTo?: string;
}) {
  const t = useTranslations("OpenData.gallery");
  const tStatus = useTranslations("OpenData.status");
  const [activeEntry, setActiveEntry] = useState<GalleryEntry | null>(null);
  const [simpleTarget, setSimpleTarget] = useState<InstallTarget | null>(null);
  const [datasetInstall, setDatasetInstall] = useState<GalleryEntry | null>(null);
  const [editTarget, setEditTarget] = useState<EditDatasetTarget | null>(null);

  function startInstall(entry: GalleryEntry) {
    setActiveEntry(null);
    if (entry.kind === "dataset") setDatasetInstall(entry);
    else if (entry.kind === "eservice") setSimpleTarget({ mode: "eservice" });
    else setSimpleTarget({ mode: "entry", entry });
  }

  async function startEditDataset(item: InstalledItem) {
    if (item.type !== "dataset") return;
    try {
      const data = await loadDatasetSourceForEditAction(item.id);
      if (!data) {
        toast.error(tStatus("toastReindexFailed"));
        return;
      }
      setActiveEntry(null);
      setEditTarget({
        sourceId: data.id,
        collectionSlug: data.collectionSlug,
        title: data.name,
        provider: data.provider,
        name: data.name,
        refreshIntervalMinutes: data.refreshIntervalMinutes,
        initial: data.payload,
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tStatus("toastReindexFailed"));
    }
  }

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
          // Not a bare dash (design rule: the "Aktiva" column is never a lone
          // "—"). A quiet worded state reads as "available to add"; the row's
          // "Lägg till" action carries the verb.
          return <span className="text-faint text-[12px]">{t("notInstalled")}</span>;
        }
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
      cell: ({ row }) => {
        const items = installed[row.original.id] ?? [];
        if (row.original.kind === "dataportal") {
          // The dataportal entry is a live search browser, not an install
          // preset — it gets its own subpage instead of the dialog.
          return (
            <Button
              size="sm"
              variant="outline"
              nativeButton={false}
              render={<Link href="/open-data/dataportal" />}
            >
              {t("browse")}
            </Button>
          );
        }
        return items.length > 0 ? (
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
            onClick={() => startInstall(row.original)}
          >
            {t("add")}
          </Button>
        );
      },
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

      <SourceStatusDialog
        entry={activeEntry}
        items={activeEntry ? (installed[activeEntry.id] ?? []) : []}
        onClose={() => setActiveEntry(null)}
        onAddSource={startInstall}
        onEditDataset={startEditDataset}
      />

      <SimpleInstallDialog
        target={simpleTarget}
        onClose={() => setSimpleTarget(null)}
        collections={collections}
        defaultCollectionSlug={defaultCollectionSlug}
        returnTo={returnTo}
      />
      <DatasetWizardDialog
        install={datasetInstall}
        edit={editTarget}
        onClose={() => {
          setDatasetInstall(null);
          setEditTarget(null);
        }}
        collections={collections}
        defaultCollectionSlug={defaultCollectionSlug}
        returnTo={returnTo}
      />
    </>
  );
}

/** The source-status panel as a centered modal: summary, source cards, footer. */
function SourceStatusDialog({
  entry,
  items,
  onClose,
  onAddSource,
  onEditDataset,
}: {
  entry: GalleryEntry | null;
  items: InstalledItem[];
  onClose: () => void;
  onAddSource: (entry: GalleryEntry) => void;
  onEditDataset: (item: InstalledItem) => void;
}) {
  const t = useTranslations("OpenData.status");
  const format = useFormatter();
  const now = useNow();
  const router = useRouter();
  const [reindexingAll, setReindexingAll] = useState(false);

  const attention = items.filter((i) => i.status.kind === "attention").length;
  const totalDocs = items.reduce((sum, i) => sum + i.documentCount, 0);
  const lastUpdated = items.reduce<string | null>(
    (acc, i) => (i.lastIndexedAt && (!acc || i.lastIndexedAt > acc) ? i.lastIndexedAt : acc),
    null,
  );

  async function reindexAll() {
    setReindexingAll(true);
    try {
      await Promise.all(items.map(reindexItem));
      toast.success(t("toastReindexAll"));
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastReindexFailed"));
    } finally {
      setReindexingAll(false);
    }
  }

  return (
    <Dialog open={entry !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="grid max-h-[calc(100dvh-4rem)] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-2xl">
        <DialogHeader className="px-5 pt-5 pb-3">
          <DialogTitle className="text-base">{entry?.label}</DialogTitle>
          <div className="text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px]">
            {attention > 0 ? (
              <StatusBadge tone="warning" appearance="dot">
                {t("needsReview", { count: attention })}
              </StatusBadge>
            ) : (
              <StatusBadge tone="positive" appearance="dot">
                {t("allHealthy")}
              </StatusBadge>
            )}
            <span aria-hidden>·</span>
            <span>{t("summaryCounts", { sources: items.length, docs: totalDocs })}</span>
            {lastUpdated ? (
              <>
                <span aria-hidden>·</span>
                <span>
                  {t("updated", { time: format.relativeTime(new Date(lastUpdated), now) })}
                </span>
              </>
            ) : null}
          </div>
        </DialogHeader>

        <div className="grid min-h-0 grid-cols-1 content-start gap-2.5 overflow-y-auto px-5 pb-3">
          {items.map((item) => (
            <SourceStatusCard key={item.id} item={item} onEdit={onEditDataset} />
          ))}
        </div>

        <div className="border-border bg-muted/40 flex flex-wrap items-center justify-between gap-3 border-t px-5 py-3">
          <span className="text-muted-foreground inline-flex items-center gap-1.5 text-[13px]">
            <ShieldCheck className="size-3.5 shrink-0" strokeWidth={1.75} />
            {t("groundingNote")}
          </span>
          <div className="flex items-center gap-2">
            {entry ? (
              <Button type="button" size="sm" variant="outline" onClick={() => onAddSource(entry)}>
                <Plus className="size-3.5" strokeWidth={2} />
                {t("addSource")}
              </Button>
            ) : null}
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={reindexAll}
              disabled={reindexingAll}
            >
              <RotateCw
                className={cn("size-3.5", reindexingAll && "animate-spin")}
                strokeWidth={1.75}
              />
              {t("reindexAll")}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** One source: icon, title, status badge, URL/tags, row actions, metrics. */
function SourceStatusCard({
  item,
  onEdit,
}: {
  item: InstalledItem;
  onEdit: (item: InstalledItem) => void;
}) {
  const t = useTranslations("OpenData.status");
  const format = useFormatter();
  const now = useNow();
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  const title = item.type === "dataset" ? item.name : item.label;
  const Icon = item.type === "dataset" ? Table2 : Globe;
  const collectionSlug =
    item.type === "dataset" ? item.collectionSlug : (item.collection?.slug ?? null);
  const openHref = item.type === "dataset" ? `/sources/dataset/${item.id}` : `/crawls/${item.id}`;
  const canReindex = item.type === "dataset" || item.collection !== null;

  async function reindex() {
    setBusy(true);
    try {
      await reindexItem(item);
      toast.success(t("toastReindex"));
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastReindexFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function togglePaused() {
    try {
      if (item.type === "dataset") {
        await setDatasetSourcePausedAction(item.id, !item.paused, item.collectionSlug);
      } else if (item.paused) {
        await resumeSourceAction(item.id);
      } else {
        await pauseSourceAction(item.id);
      }
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastReindexFailed"));
    }
  }

  const nextRun =
    !item.autoRefresh || !item.nextRefreshAt
      ? t("manual")
      : t("nextRunValue", {
          time: format.dateTime(new Date(item.nextRefreshAt), {
            hour: "2-digit",
            minute: "2-digit",
          }),
          cadence: cadenceWord(item.refreshIntervalMinutes, t),
        });
  const indexed =
    item.status.kind === "indexing"
      ? t("inProgress")
      : item.lastIndexedAt
        ? format.relativeTime(new Date(item.lastIndexedAt), now)
        : "—";

  return (
    <div className="border-border-soft min-w-0 rounded-lg border p-3">
      <div className="flex items-start gap-3">
        <span className="bg-surface-2 border-border-soft text-muted-foreground flex size-9 shrink-0 items-center justify-center rounded-md border">
          <Icon className="size-4" strokeWidth={1.75} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate text-sm font-medium">{title}</span>
            <SourceStatusBadge status={item.status} />
          </div>
          <div className="text-muted-foreground mt-0.5 text-[11px]">
            {item.type === "crawl" ? (
              // Block + truncate: a long unbreakable URL must clip to the card,
              // not push the whole modal into horizontal scroll.
              <span className="block truncate font-mono">{item.url}</span>
            ) : null}
            {item.tags.length > 0 ? (
              <div className="mt-1 flex flex-wrap items-center gap-1.5">
                {item.tags.map((tag) => (
                  <Badge key={tag.key} variant="secondary" className="text-[11px]">
                    {tag.label}
                  </Badge>
                ))}
              </div>
            ) : null}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {canReindex ? (
            <button
              type="button"
              onClick={reindex}
              disabled={busy}
              aria-label={t("reindex")}
              className={ICON_BTN}
            >
              <RotateCw className={cn("size-4", busy && "animate-spin")} strokeWidth={1.75} />
            </button>
          ) : null}
          {openHref ? (
            <Link href={openHref} aria-label={t("open")} className={ICON_BTN}>
              <ArrowUpRight className="size-4" strokeWidth={1.75} />
            </Link>
          ) : null}
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <button type="button" aria-label={t("more")} className={ICON_BTN}>
                  <MoreHorizontal className="size-4" strokeWidth={1.75} />
                </button>
              }
            />
            <DropdownMenuContent align="end">
              {item.type === "dataset" ? (
                <DropdownMenuItem onClick={() => onEdit(item)}>
                  <Pencil className="size-4" strokeWidth={1.75} />
                  {t("edit")}
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem onClick={togglePaused}>
                {item.paused ? t("resume") : t("pause")}
              </DropdownMenuItem>
              {collectionSlug ? (
                <DropdownMenuItem render={<Link href={`/collections/${collectionSlug}`} />}>
                  {t("openCollection")}
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <div className="border-border-soft mt-3 grid grid-cols-3 gap-3 border-t pt-3">
        <Metric label={t("metrics.documents")} value={format.number(item.documentCount)} />
        <Metric label={t("metrics.indexed")} value={indexed} />
        <Metric label={t("metrics.nextRun")} value={nextRun} />
      </div>
    </div>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="grid min-w-0 gap-1">
      <span className="text-muted-foreground text-[10px] tracking-wide uppercase">{label}</span>
      <span className="text-foreground truncate font-mono text-[12px]">{value}</span>
    </div>
  );
}

function SourceStatusBadge({ status }: { status: SourceStatus }) {
  const t = useTranslations("OpenData.status");
  switch (status.kind) {
    case "indexed":
      return <StatusBadge tone="positive">{t("indexed")}</StatusBadge>;
    case "indexing":
      return (
        <StatusBadge tone="neutral">
          {status.progressPercent !== null
            ? t("indexingPct", { pct: status.progressPercent })
            : t("indexing")}
        </StatusBadge>
      );
    case "attention":
      return (
        <StatusBadge tone="warning">
          {status.staleDays !== null ? t("staleDays", { days: status.staleDays }) : t("stale")}
        </StatusBadge>
      );
    case "paused":
      return <StatusBadge tone="neutral">{t("paused")}</StatusBadge>;
    case "never-run":
      return <StatusBadge tone="neutral">{t("neverRun")}</StatusBadge>;
  }
}

function cadenceWord(minutes: number | null, t: (key: string) => string): string {
  if (minutes === 24 * 60) return t("cadence.daily");
  if (minutes === 7 * 24 * 60) return t("cadence.weekly");
  if (minutes === 30 * 24 * 60) return t("cadence.monthly");
  return t("cadence.scheduled");
}
