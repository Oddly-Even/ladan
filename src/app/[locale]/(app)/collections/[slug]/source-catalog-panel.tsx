"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileText,
  Globe,
  Landmark,
  MoreHorizontal,
  NotebookPen,
  RefreshCw,
  Search,
  Shield,
  Trash2,
  Webhook,
} from "lucide-react";
import { useFormatter, useNow, useTranslations } from "next-intl";

import { cn } from "@/lib/utils";
import { Link, useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { ConfirmDialog } from "@/components/ui/form-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Pagination,
  PaginationContent,
  PaginationEllipsis,
  PaginationItem,
} from "@/components/ui/pagination";
import { pageItems } from "@/app/[locale]/(app)/_components/page-items";
import {
  AddSourceTypePicker,
  type AddSourceHandle,
  type SourceTypeCardKey,
} from "@/app/[locale]/(app)/_components/add-source-type-picker";
import type { EmbeddingModelOption } from "@/components/inline-collection-create";
import type { AvailableCollection } from "./new-source-dialog";
import {
  compareByAttention,
  fileFormatLabel,
  fileToEntry,
  PREVIEW_CAP,
  SOURCE_KIND_ORDER,
  type SourceCatalog,
  type SourceDescriptor,
  type SourceEntry,
  type SourceKind,
  type SourceMetric,
} from "@/lib/sources/source-catalog-types";
import { listFilesForCollectionAction } from "@/app/actions/uploaded-files";
import { bulkSourceCatalogAction } from "@/app/actions/sources";
import { SourceClassificationChip } from "@/components/sources/source-classification";
import { SourceStatusPill, StatusStrip } from "./source-status-pill";
import { FilePreviewDialog } from "./file-preview-dialog";
import { FileClassificationDialog } from "./file-classification-dialog";

const FILES_PAGE_SIZE = 20;

const KIND_ICON: Record<SourceKind, typeof Globe> = {
  web: Globe,
  file: FileText,
  curated: NotebookPen,
  dataset: Landmark,
  push: Webhook,
};

type ChipKey = SourceKind | "all";

export function SourceCatalogPanel({
  collectionSlug,
  catalog,
  maxUploadMb,
  embeddingModelName,
  availableCollections,
  embeddingModels,
  defaultEmbeddingModelId,
  disabledSourceTypes,
}: {
  collectionSlug: string;
  catalog: SourceCatalog;
  maxUploadMb: number;
  embeddingModelName?: string;
  availableCollections?: AvailableCollection[];
  embeddingModels?: EmbeddingModelOption[];
  defaultEmbeddingModelId?: string;
  /** Instance-wide disabled types (admin setting) — hidden from the picker. */
  disabledSourceTypes?: ReadonlyArray<SourceTypeCardKey>;
}) {
  const t = useTranslations("Collections.sourceCatalog");
  const router = useRouter();
  const addRef = useRef<AddSourceHandle>(null);

  const [activeChip, setActiveChip] = useState<ChipKey>("all");
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState<Set<SourceKind>>(new Set());
  const [dragActive, setDragActive] = useState(false);

  // Selection: page/overview-scoped explicit ids, or the whole-set escalation.
  const [selected, setSelected] = useState<Map<string, SourceKind>>(new Map());
  const [allInScope, setAllInScope] = useState(false);
  const [confirming, setConfirming] = useState<null | "delete">(null);
  const [busy, setBusy] = useState(false);

  // Focused file view: paginated, fetched on demand (the catalog only carries a
  // preview). Other kinds are small and already fully loaded in `catalog`.
  const [filePage, setFilePage] = useState(1);
  const [fileRows, setFileRows] = useState<SourceEntry[]>([]);
  const [fileTotal, setFileTotal] = useState(catalog.fileTotal);

  const focused = activeChip !== "all";
  const focusedFiles = activeChip === "file";

  const fetchFiles = useCallback(
    async (target: number) => {
      const res = await listFilesForCollectionAction(collectionSlug, {
        limit: FILES_PAGE_SIZE,
        offset: (target - 1) * FILES_PAGE_SIZE,
      });
      setFileRows(res.items.map(fileToEntry));
      setFileTotal(res.total);
      return res;
    },
    [collectionSlug],
  );

  useEffect(() => {
    if (!focusedFiles) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    async function tick() {
      const res = await fetchFiles(filePage).catch(() => null);
      if (cancelled) return;
      const active =
        res?.items.some((f) => f.status === "queued" || f.status === "processing") ?? false;
      timer = setTimeout(tick, active ? 3_000 : 30_000);
    }
    void tick();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [focusedFiles, filePage, fetchFiles]);

  function selectChip(chip: ChipKey) {
    setActiveChip(chip);
    setQuery("");
    clearSelection();
    if (chip === "file") setFilePage(1);
  }

  // Entries to render: the catalog set in overview; the fetched page when
  // focusing files. A free-text query filters the loaded rows by title/host.
  const rowsByKind = useMemo(() => {
    const source = focusedFiles ? fileRows : catalog.entries;
    const q = query.trim().toLowerCase();
    const filtered = q ? source.filter((e) => e.title.toLowerCase().includes(q)) : source;
    const map = new Map<SourceKind, SourceEntry[]>();
    for (const e of filtered) {
      if (focused && e.kind !== activeChip) continue;
      const list = map.get(e.kind) ?? [];
      list.push(e);
      map.set(e.kind, list);
    }
    return map;
  }, [catalog.entries, fileRows, focusedFiles, focused, activeChip, query]);

  const visibleGroups = focused
    ? catalog.groups.filter((g) => g.kind === activeChip)
    : catalog.groups;

  // --- selection -----------------------------------------------------------
  const loadedEntries = focusedFiles ? fileRows : catalog.entries;
  const selectedCount = allInScope
    ? focused
      ? catalog.typeCounts[activeChip as SourceKind]
      : catalog.typeCounts.all
    : selected.size;

  function clearSelection() {
    setSelected(new Map());
    setAllInScope(false);
  }
  function toggleOne(entry: SourceEntry) {
    setAllInScope(false);
    setSelected((prev) => {
      const next = new Map(prev);
      if (next.has(entry.id)) next.delete(entry.id);
      else next.set(entry.id, entry.kind);
      return next;
    });
  }
  function toggleGroup(kind: SourceKind, entries: SourceEntry[]) {
    setAllInScope(false);
    const allSel = entries.every((e) => selected.has(e.id));
    setSelected((prev) => {
      const next = new Map(prev);
      for (const e of entries) {
        if (allSel) next.delete(e.id);
        else next.set(e.id, e.kind);
      }
      return next;
    });
  }
  function toggleAllLoaded() {
    setAllInScope(false);
    const allSel = loadedEntries.every((e) => selected.has(e.id));
    setSelected(() => {
      if (allSel) return new Map();
      return new Map(loadedEntries.map((e) => [e.id, e.kind]));
    });
  }

  // Whole-set escalation is offered when the loaded rows are all selected but
  // the true count is larger (a paginated file group, or capped previews).
  const trueScopeCount = focused
    ? catalog.typeCounts[activeChip as SourceKind]
    : catalog.typeCounts.all;
  const offerSelectAll =
    !allInScope &&
    selected.size > 0 &&
    loadedEntries.every((e) => selected.has(e.id)) &&
    trueScopeCount > selected.size;

  async function runBulk(op: "reindex" | "delete") {
    setBusy(true);
    try {
      const selector = allInScope
        ? { mode: "all" as const, ...(focused ? { type: activeChip as SourceKind } : {}) }
        : {
            mode: "explicit" as const,
            items: [...selected].map(([id, kind]) => ({ id, kind })),
          };
      const res = await bulkSourceCatalogAction(collectionSlug, { op, selector });
      toast.success(
        op === "delete"
          ? t("bulk.deletedToast", { count: res.ok })
          : t("bulk.reindexToast", { count: res.ok }),
        res.failed + res.skipped > 0
          ? { description: t("bulk.partialNote", { failed: res.failed, skipped: res.skipped }) }
          : undefined,
      );
      clearSelection();
      if (focusedFiles) await fetchFiles(1);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("bulk.failedToast"));
    } finally {
      setBusy(false);
      setConfirming(null);
    }
  }

  // --- drag-and-drop shortcut ----------------------------------------------
  function onDrop(e: React.DragEvent) {
    e.preventDefault();
    setDragActive(false);
    const files = Array.from(e.dataTransfer.files ?? []);
    if (files.length > 0) addRef.current?.openFileStep(files);
  }

  const filesPageCount = Math.max(1, Math.ceil(fileTotal / FILES_PAGE_SIZE));

  return (
    <section className="grid gap-4">
      {/* Header: title + subtitle, search + add-source. */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="grid gap-1">
          <h2 className="font-heading text-[22px] font-bold tracking-[-0.02em]">{t("heading")}</h2>
          <p className="text-muted-foreground font-mono text-[13px]">
            {t("subtitle", {
              sources: catalog.totals.sources,
              documents: catalog.totals.documents,
            })}
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <div className="border-border bg-card focus-within:border-brand focus-within:ring-brand-ring flex w-[220px] items-center gap-2 rounded-lg border px-3 py-2 transition-colors focus-within:ring-[3px]">
            <Search className="text-muted-foreground size-4 shrink-0" aria-hidden />
            <Input
              value={query}
              onChange={(e) => setQuery(e.currentTarget.value)}
              placeholder={t("searchPlaceholder")}
              aria-label={t("searchPlaceholder")}
              className="h-auto border-0 bg-transparent p-0 text-[13.5px] focus-visible:ring-0"
            />
          </div>
          <AddSourceTypePicker
            ref={addRef}
            collectionSlug={collectionSlug}
            embeddingModelName={embeddingModelName}
            availableCollections={availableCollections}
            embeddingModels={embeddingModels}
            defaultEmbeddingModelId={defaultEmbeddingModelId}
            maxUploadMb={maxUploadMb}
            excludeTypes={disabledSourceTypes}
          />
        </div>
      </div>

      {/* Chip row: Alla + per-kind type filters. */}
      <div className="flex flex-wrap items-center gap-2">
        <Chip
          label={t("chip.all")}
          count={catalog.typeCounts.all}
          active={activeChip === "all"}
          onClick={() => selectChip("all")}
        />
        {SOURCE_KIND_ORDER.map((kind) => {
          const Icon = KIND_ICON[kind];
          return (
            <Chip
              key={kind}
              label={t(`chip.${kind}`)}
              count={catalog.typeCounts[kind]}
              icon={<Icon className="size-3.5" strokeWidth={1.75} aria-hidden />}
              active={activeChip === kind}
              onClick={() => selectChip(kind)}
            />
          );
        })}
      </div>

      {!focused ? <StatusStrip summary={catalog.statusSummary} /> : null}

      {/* List container. */}
      <div
        onDragEnter={(e) => {
          e.preventDefault();
          setDragActive(true);
        }}
        onDragOver={(e) => {
          e.preventDefault();
          setDragActive(true);
        }}
        onDragLeave={(e) => {
          if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
          setDragActive(false);
        }}
        onDrop={onDrop}
        className={cn(
          "border-border-subtle bg-card ring-foreground/5 relative overflow-hidden rounded-xl border ring-1",
          dragActive && "border-brand ring-brand-ring",
        )}
      >
        {/* Master header / bulk bar. */}
        {selectedCount > 0 ? (
          <div className="border-border bg-brand-muted/30 flex min-h-14 items-center gap-3 border-b px-4 py-2">
            <Checkbox checked aria-label={t("bulk.clear")} onCheckedChange={clearSelection} />
            <span className="text-brand-strong text-sm font-medium">
              {t("bulk.selected", { count: selectedCount })}
            </span>
            <div className="ml-auto flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => runBulk("reindex")}
              >
                <RefreshCw />
                {t("bulk.reindex")}
              </Button>
              <Button
                variant="destructive"
                size="sm"
                disabled={busy}
                onClick={() => setConfirming("delete")}
              >
                <Trash2 />
                {t("bulk.delete", { count: selectedCount })}
              </Button>
              <button
                type="button"
                onClick={clearSelection}
                className="text-muted-foreground hover:text-foreground text-sm underline-offset-2 hover:underline"
              >
                {t("bulk.clear")}
              </button>
            </div>
          </div>
        ) : (
          <div className="border-border flex min-h-14 items-center gap-3 border-b px-4 py-2">
            <Checkbox
              checked={loadedEntries.length > 0 && loadedEntries.every((e) => selected.has(e.id))}
              indeterminate={selected.size > 0 && !loadedEntries.every((e) => selected.has(e.id))}
              onCheckedChange={toggleAllLoaded}
              aria-label={t("selectAll")}
            />
            <span className="text-sm font-medium">{t("selectAll")}</span>
            <span className="text-muted-foreground ml-auto hidden font-mono text-[12px] sm:block">
              {t("selectHint")}
            </span>
          </div>
        )}

        {offerSelectAll ? (
          <div className="border-border bg-surface-2/50 border-b px-4 py-2 text-center">
            <button
              type="button"
              onClick={() => setAllInScope(true)}
              className="text-brand text-[13px] underline-offset-2 hover:underline"
            >
              {t("bulk.selectAllInScope", { count: trueScopeCount })}
            </button>
          </div>
        ) : null}

        {visibleGroups.length === 0 ? (
          <div className="text-muted-foreground px-4 py-10 text-center text-sm">{t("empty")}</div>
        ) : (
          visibleGroups.map((group) => {
            const all = (rowsByKind.get(group.kind) ?? []).slice().sort(compareByAttention);
            const isCollapsed = collapsed.has(group.kind);
            const shown = focused ? all : all.slice(0, PREVIEW_CAP);
            const Icon = KIND_ICON[group.kind];
            const groupSelected = shown.length > 0 && shown.every((e) => selected.has(e.id));
            const groupSome = shown.some((e) => selected.has(e.id)) && !groupSelected;
            return (
              <div key={group.kind} className="border-border border-b last:border-b-0">
                {/* Group header — mono eyebrow on a tinted band so it reads as
                    a section divider, not another source row. */}
                <div className="bg-surface-2/60 flex items-center gap-3 px-4 py-2">
                  <Checkbox
                    checked={groupSelected}
                    indeterminate={groupSome}
                    onCheckedChange={() => toggleGroup(group.kind, shown)}
                    aria-label={t(`group.${group.kind}`)}
                  />
                  <Icon className="text-muted-foreground size-3.5" strokeWidth={1.75} aria-hidden />
                  <span className="text-muted-foreground font-mono text-[10.5px] font-medium tracking-[0.07em] uppercase">
                    {t(`group.${group.kind}`)}
                  </span>
                  <span className="text-muted-foreground text-[11px] tabular-nums">
                    {group.count}
                  </span>
                  <button
                    type="button"
                    aria-label={t("toggleGroup")}
                    onClick={() =>
                      setCollapsed((prev) => {
                        const next = new Set(prev);
                        if (next.has(group.kind)) next.delete(group.kind);
                        else next.add(group.kind);
                        return next;
                      })
                    }
                    className="text-muted-foreground hover:text-foreground ml-auto rounded-sm p-1"
                  >
                    <ChevronDown
                      className={cn("size-4 transition-transform", isCollapsed && "-rotate-90")}
                      aria-hidden
                    />
                  </button>
                </div>

                {/* Rows. */}
                {isCollapsed ? null : (
                  <ul className="divide-border/70 divide-y">
                    {shown.map((entry) => (
                      <SourceCatalogRow
                        key={entry.id}
                        entry={entry}
                        collectionSlug={collectionSlug}
                        selected={selected.has(entry.id)}
                        onToggle={() => toggleOne(entry)}
                        onMutated={() => {
                          if (focusedFiles) void fetchFiles(filePage);
                          router.refresh();
                        }}
                      />
                    ))}
                    {!focused && group.count > shown.length ? (
                      <li>
                        <button
                          type="button"
                          onClick={() => selectChip(group.kind)}
                          className="text-brand hover:bg-surface-2/40 flex w-full items-center justify-center gap-1 px-4 py-2.5 text-[13px] font-medium"
                        >
                          {t("showAll", { count: group.count, kind: t(`group.${group.kind}`) })}
                          <ChevronRight className="size-3.5" aria-hidden />
                        </button>
                      </li>
                    ) : null}
                  </ul>
                )}
              </div>
            );
          })
        )}

        {dragActive ? (
          <div className="bg-brand-muted/40 text-brand pointer-events-none absolute inset-0 grid place-items-center text-sm font-medium">
            {t("dropActive")}
          </div>
        ) : null}
      </div>

      {/* Focused-file pagination. */}
      {focusedFiles && filesPageCount > 1 ? (
        <Pagination>
          <PaginationContent>
            <PaginationItem>
              <Button
                variant="ghost"
                size="sm"
                disabled={filePage <= 1}
                onClick={() => setFilePage((p) => p - 1)}
              >
                <ChevronLeft data-icon="inline-start" />
                {t("pagination.previous")}
              </Button>
            </PaginationItem>
            {pageItems(filePage, filesPageCount).map((item, index) => (
              <PaginationItem key={`${item}-${index}`}>
                {item === "ellipsis" ? (
                  <PaginationEllipsis />
                ) : (
                  <Button
                    variant={item === filePage ? "outline" : "ghost"}
                    size="icon"
                    aria-current={item === filePage ? "page" : undefined}
                    onClick={() => setFilePage(item)}
                  >
                    {item}
                  </Button>
                )}
              </PaginationItem>
            ))}
            <PaginationItem>
              <Button
                variant="ghost"
                size="sm"
                disabled={filePage >= filesPageCount}
                onClick={() => setFilePage((p) => p + 1)}
              >
                {t("pagination.next")}
                <ChevronRight data-icon="inline-end" />
              </Button>
            </PaginationItem>
          </PaginationContent>
        </Pagination>
      ) : null}

      <ConfirmDialog
        open={confirming === "delete"}
        onOpenChange={(open) => setConfirming(open ? "delete" : null)}
        contentClassName="sm:max-w-sm"
        title={t("bulk.confirmTitle", { count: selectedCount })}
        description={t("bulk.confirmBody", { count: selectedCount })}
        destructive
        pending={busy}
        confirmLabel={t("bulk.delete", { count: selectedCount })}
        onConfirm={() => runBulk("delete")}
      />
    </section>
  );
}

function Chip({
  label,
  count,
  icon,
  active,
  onClick,
}: {
  label: string;
  count: number;
  icon?: React.ReactNode;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "inline-flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-[13px] font-medium transition-colors",
        active
          ? "border-foreground bg-foreground text-background"
          : "border-border bg-card text-fg-2 hover:bg-surface-2",
      )}
    >
      {icon}
      {label}
      <span
        className={cn("font-mono text-[12px]", active ? "opacity-80" : "text-muted-foreground")}
      >
        {count}
      </span>
    </button>
  );
}

function SourceCatalogRow({
  entry,
  collectionSlug,
  selected,
  onToggle,
  onMutated,
}: {
  entry: SourceEntry;
  collectionSlug: string;
  selected: boolean;
  onToggle: () => void;
  onMutated: () => void;
}) {
  const t = useTranslations("Collections.sourceCatalog");
  const format = useFormatter();
  const now = useNow();
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [classifying, setClassifying] = useState(false);
  const Icon = KIND_ICON[entry.kind];
  const canReindex = entry.kind === "web" || entry.kind === "file" || entry.kind === "dataset";

  async function single(op: "reindex" | "delete") {
    setBusy(true);
    try {
      await bulkSourceCatalogAction(collectionSlug, {
        op,
        selector: { mode: "explicit", items: [{ id: entry.id, kind: entry.kind }] },
      });
      toast.success(op === "delete" ? t("row.deletedToast") : t("row.reindexToast"));
      onMutated();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("bulk.failedToast"));
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  }

  const title = entry.detailHref ? (
    <Link
      href={entry.detailHref}
      className="hover:text-brand truncate font-medium transition-colors"
    >
      {entry.title}
    </Link>
  ) : entry.kind === "file" ? (
    <button
      type="button"
      onClick={() => setPreviewing(true)}
      className="hover:text-brand truncate text-left font-medium transition-colors"
    >
      {entry.title}
    </button>
  ) : (
    <span className="truncate font-medium">{entry.title}</span>
  );

  return (
    <li
      className={cn(
        "hover:bg-surface-2/40 flex items-center gap-3 px-4 py-3",
        selected && "bg-brand-muted/20",
      )}
    >
      <Checkbox checked={selected} onCheckedChange={onToggle} aria-label={entry.title} />
      <span className="bg-surface-2 text-muted-foreground grid size-9 shrink-0 place-items-center rounded-lg">
        <Icon className="size-4" strokeWidth={1.75} aria-hidden />
      </span>
      <div className="grid min-w-0 flex-1 gap-0.5">
        <div className="flex min-w-0 items-center gap-2 text-sm">{title}</div>
        <div className="flex min-w-0 items-center gap-2">
          <RowSubtitle descriptor={entry.descriptor} />
          {entry.descriptor.kind === "file" ? (
            <SourceClassificationChip
              authorityTier={entry.descriptor.authorityTier}
              sensitivity={entry.descriptor.sensitivity}
            />
          ) : null}
        </div>
      </div>
      <RowMetric metric={entry.metric} embeddingsOk={entry.embeddingsOk} />
      <SourceStatusPill status={entry.status} />
      <span className="text-muted-foreground w-28 shrink-0 text-right font-mono text-[11px]">
        {entry.updatedAt
          ? entry.kind === "web"
            ? format.dateTime(new Date(entry.updatedAt), {
                day: "numeric",
                month: "short",
                hour: "2-digit",
                minute: "2-digit",
              })
            : format.relativeTime(new Date(entry.updatedAt), now)
          : "—"}
      </span>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button size="icon-sm" variant="ghost" aria-label={t("row.actions")} disabled={busy}>
              <MoreHorizontal />
            </Button>
          }
        />
        <DropdownMenuContent align="end" className="w-auto whitespace-nowrap">
          {entry.detailHref ? (
            <DropdownMenuItem render={<Link href={entry.detailHref} />}>
              <ChevronRight />
              {t("row.open")}
            </DropdownMenuItem>
          ) : null}
          {canReindex ? (
            <DropdownMenuItem onClick={() => single("reindex")}>
              <RefreshCw />
              {t("row.reindex")}
            </DropdownMenuItem>
          ) : null}
          {entry.descriptor.kind === "file" ? (
            <DropdownMenuItem onClick={() => setClassifying(true)}>
              <Shield />
              {t("row.classify")}
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={() => setConfirming(true)}>
            <Trash2 />
            {t("row.delete")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        contentClassName="sm:max-w-sm"
        title={t("row.confirmTitle")}
        description={t("row.confirmBody", { name: entry.title })}
        destructive
        pending={busy}
        confirmLabel={t("row.delete")}
        onConfirm={() => single("delete")}
      />

      {entry.kind === "file" ? (
        <FilePreviewDialog
          collectionSlug={collectionSlug}
          file={{ id: entry.id, name: entry.title }}
          open={previewing}
          onOpenChange={setPreviewing}
        />
      ) : null}

      {entry.descriptor.kind === "file" ? (
        <FileClassificationDialog
          collectionSlug={collectionSlug}
          file={{
            id: entry.id,
            name: entry.title,
            authorityTier: entry.descriptor.authorityTier,
            sensitivity: entry.descriptor.sensitivity,
          }}
          open={classifying}
          onOpenChange={setClassifying}
          onMutated={onMutated}
        />
      ) : null}
    </li>
  );
}

function RowSubtitle({ descriptor }: { descriptor: SourceDescriptor }) {
  const t = useTranslations("Collections.sourceCatalog");
  const tBytes = useTranslations("Collections.files.bytes");
  const cls = "text-muted-foreground truncate font-mono text-[11px]";

  function bytes(n: number): string {
    if (n < 1024) return tBytes("b", { n });
    if (n < 1024 * 1024) return tBytes("kb", { n: (n / 1024).toFixed(1) });
    return tBytes("mb", { n: (n / (1024 * 1024)).toFixed(1) });
  }
  function cadence(minutes: number | null): string {
    if (minutes == null) return t("cadence.manual");
    if (minutes % 1440 === 0) return t("cadence.everyDays", { days: minutes / 1440 });
    return t("cadence.everyHours", { hours: Math.max(1, Math.round(minutes / 60)) });
  }

  switch (descriptor.kind) {
    case "web":
      return (
        <span className={cls}>
          {descriptor.path || "/"} · {cadence(descriptor.refreshIntervalMinutes)}
        </span>
      );
    case "file":
      return (
        <span className={cls}>
          {fileFormatLabel(descriptor.mime)}
          {descriptor.tabular ? ` · ${t("tabularTag")}` : ""} · {bytes(descriptor.sizeBytes)}
        </span>
      );
    case "curated":
      return (
        <span className={cls}>
          {t("curatedMeta")}
          {descriptor.docCount === 0 ? ` · ${t("curatedEmptyDraft")}` : ""}
        </span>
      );
    case "dataset":
      return (
        <span className={cls}>
          {t("datasetMeta")}
          {descriptor.provider ? ` · ${descriptor.provider}` : ""} ·{" "}
          {cadence(descriptor.refreshIntervalMinutes)}
        </span>
      );
    case "push":
      return <span className={cls}>{descriptor.endpointPath}</span>;
  }
}

function RowMetric({
  metric,
  embeddingsOk,
}: {
  metric: SourceMetric | null;
  embeddingsOk: boolean | null;
}) {
  const t = useTranslations("Collections.sourceCatalog.metric");
  const format = useFormatter();
  if (!metric && embeddingsOk == null) return null;
  return (
    <div className="hidden items-center gap-6 md:flex">
      {metric ? (
        <span className="text-right">
          <span className="text-foreground block text-sm font-semibold tabular-nums">
            {metric.kind === "queryable" ? t("queryableValue") : format.number(metric.value)}
          </span>
          <span className="text-faint block font-mono text-[10px] tracking-wide uppercase">
            {t(metric.kind)}
          </span>
        </span>
      ) : null}
      {embeddingsOk != null ? (
        <span className="text-right">
          <span className="text-foreground block text-sm font-semibold">
            {embeddingsOk ? t("embeddingsOk") : t("embeddingsMissing")}
          </span>
          <span className="text-faint block font-mono text-[10px] tracking-wide uppercase">
            {t("embeddings")}
          </span>
        </span>
      ) : null}
    </div>
  );
}
