"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  FileText,
  Loader2,
  MoreHorizontal,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { useTranslations } from "next-intl";

import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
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
import { EmptyState } from "@/components/ui/empty-state";
import { cn } from "@/lib/utils";
import { pageItems } from "@/app/[locale]/(app)/_components/page-items";
import {
  bulkDeleteFilesAction,
  deleteFileAction,
  listFilesForCollectionAction,
  reingestFileAction,
  uploadFileAction,
} from "@/app/actions/uploaded-files";
import { FilePreviewDialog } from "./file-preview-dialog";

/** Files per page in the panel; also drives the server page's first-page fetch. */
export const FILES_PAGE_SIZE = 20;

type FilesPage = Awaited<ReturnType<typeof listFilesForCollectionAction>>;
type UploadedFileRow = FilesPage["items"][number];

/** Client-only optimistic row shown while a file's multipart POST is in flight. */
type UploadingRow = { tempId: string; name: string; sizeBytes: number };

// Accepted upload types. The browser's MIME hint can be empty (notably for .md),
// so we also map by extension via `guessMimeFromName`.
const ACCEPTED_MIME_TYPES = [
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "text/markdown",
  "text/plain",
  // Tabular files — ingested as queryable datasets (schema + samples, no
  // chunks/embeddings), served by the collection dataset tools.
  "text/csv",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
];
const ACCEPTED_EXTENSIONS = ".pdf,.docx,.md,.txt,.csv,.xlsx";

/**
 * Live-updating, paginated panel of files attached to a Collection.
 *
 * The whole panel is a dropzone: drop one or more files anywhere on it, or
 * click "+ Ladda upp fil" to multi-select from the OS picker. Each file is
 * uploaded with its own multipart POST (sequential); an optimistic "uploading"
 * row renders immediately and is swapped for the real `queued` row once the
 * current page is re-fetched.
 *
 * Data: the panel fetches its current page via `listFilesForCollectionAction`
 * (`{ items, total }`) — on mount, on page change, after every mutation, and on
 * a poll (3s while any row is `queued`/`processing`, else 30s). `initialFiles` /
 * `initialTotal` seed page 1 so there's no first-paint flash.
 *
 * Selection has two modes so an operator can clear out a large Collection:
 *   - explicit ids (`selectedIds`) — the default, may span pages;
 *   - "all matching" (`allMatching` + `excludedIds`) — every file in the
 *     collection minus a few, deleted server-side in one request.
 */
export function UploadedFilesPanel({
  collectionSlug,
  initialFiles,
  initialTotal,
}: {
  collectionSlug: string;
  initialFiles: UploadedFileRow[];
  initialTotal: number;
}) {
  const tDetail = useTranslations("Collections.detail");
  const tPanel = useTranslations("Collections.files.panel");
  const tUpload = useTranslations("Collections.files.upload");
  const tBulk = useTranslations("Collections.files.bulk");
  const tPag = useTranslations("Collections.files.pagination");
  const [files, setFiles] = useState<UploadedFileRow[]>(initialFiles);
  const [total, setTotal] = useState(initialTotal);
  const [page, setPage] = useState(1);
  const [uploading, setUploading] = useState<UploadingRow[]>([]);
  const [dragActive, setDragActive] = useState(false);
  // Selection: explicit-ids mode vs "all matching minus excludedIds" mode.
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [allMatching, setAllMatching] = useState(false);
  const [excludedIds, setExcludedIds] = useState<Set<string>>(new Set());
  const [confirmingBulkDelete, setConfirmingBulkDelete] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  // Monotonic counter for temp row ids — Math.random()/Date.now() are avoided so
  // SSR and the lint rules stay happy; uniqueness within a session is enough.
  const tempIdRef = useRef(0);

  const pageCount = Math.max(1, Math.ceil(total / FILES_PAGE_SIZE));

  const fetchPage = useCallback(
    async (target: number) => {
      try {
        const res = await listFilesForCollectionAction(collectionSlug, {
          limit: FILES_PAGE_SIZE,
          offset: (target - 1) * FILES_PAGE_SIZE,
        });
        setFiles(res.items);
        setTotal(res.total);
        return res;
      } catch {
        return null;
      }
    },
    [collectionSlug],
  );

  // Fetch on mount + whenever the page changes, then poll the current page.
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    async function tick() {
      const res = await fetchPage(page);
      if (cancelled) return;
      const hasActive =
        res?.items.some((f) => f.status === "queued" || f.status === "processing") ?? false;
      timer = setTimeout(tick, hasActive ? 3_000 : 30_000);
    }
    void tick();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [fetchPage, page]);

  // A row mutated (single delete / re-ingest) — refetch and clamp the page if
  // it just emptied out.
  const onRowChanged = useCallback(async () => {
    const res = await fetchPage(page);
    if (res && res.items.length === 0 && page > 1) {
      setPage(Math.max(1, Math.ceil(res.total / FILES_PAGE_SIZE)));
    }
  }, [fetchPage, page]);

  async function uploadFiles(picked: File[]) {
    if (picked.length === 0) return;

    // Partition into accepted vs rejected up front so the toast for an
    // unsupported file fires immediately rather than mid-batch.
    const accepted: { file: File; row: UploadingRow }[] = [];
    for (const file of picked) {
      const mime = file.type || guessMimeFromName(file.name);
      if (!ACCEPTED_MIME_TYPES.includes(mime)) {
        toast.error(
          tUpload("unsupportedType", { mime: mime || tUpload("unsupportedTypeUnknown") }),
        );
        continue;
      }
      const tempId = `up-${tempIdRef.current++}`;
      accepted.push({ file, row: { tempId, name: file.name, sizeBytes: file.size } });
    }
    if (accepted.length === 0) return;

    // New files are newest-first → page 1. Jump there so the optimistic rows
    // (and then the real `queued` rows) are actually visible.
    setPage(1);
    setUploading((prev) => [...prev, ...accepted.map((a) => a.row)]);

    // Sequential — no thundering herd of multipart POSTs. A single toast tracks
    // the batch (`done/total`) instead of one toast per file.
    const total = accepted.length;
    const toastId = `upload-${accepted[0]?.row.tempId ?? "batch"}`;
    let done = 0;
    let failed = 0;
    let lastError: string | undefined;
    toast.loading(tUpload("uploadingProgress", { done, total }), { id: toastId });

    for (const { file } of accepted) {
      try {
        const form = new FormData();
        form.append("file", file);
        await uploadFileAction(collectionSlug, form);
      } catch (err) {
        failed += 1;
        if (err instanceof Error) lastError = err.message;
      } finally {
        done += 1;
        // Placeholder rows stay put until the page-1 refetch swaps them out —
        // only the progress toast advances per file.
        if (done < total) {
          toast.loading(tUpload("uploadingProgress", { done, total }), { id: toastId });
        }
      }
    }

    const ok = total - failed;
    if (failed === 0) {
      toast.success(tUpload("uploadedCount", { count: ok }), { id: toastId });
    } else if (ok === 0) {
      toast.error(tUpload("uploadFailedCount", { count: failed }), {
        id: toastId,
        description: lastError,
      });
    } else {
      toast.error(tUpload("uploadedPartial", { ok, failed, total }), {
        id: toastId,
        description: lastError,
      });
    }

    // Atomic swap: pull the fresh page 1 (now containing the queued rows), then
    // drop the optimistic placeholders.
    await fetchPage(1);
    setUploading([]);
  }

  function onDrop(e: React.DragEvent) {
    e.preventDefault();
    setDragActive(false);
    void uploadFiles(Array.from(e.dataTransfer.files ?? []));
  }

  // --- selection -----------------------------------------------------------
  const isSelected = (id: string) => (allMatching ? !excludedIds.has(id) : selectedIds.has(id));
  const selectedCount = allMatching ? Math.max(0, total - excludedIds.size) : selectedIds.size;

  function toggleSelected(id: string) {
    if (allMatching) {
      setExcludedIds((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
    } else {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
    }
  }

  const pageAllSelected = files.length > 0 && files.every((f) => isSelected(f.id));
  const pageSomeSelected = files.some((f) => isSelected(f.id)) && !pageAllSelected;

  function toggleSelectPage() {
    const pageIds = files.map((f) => f.id);
    const select = !pageAllSelected;
    if (allMatching) {
      setExcludedIds((prev) => {
        const next = new Set(prev);
        // select → un-exclude; deselect → exclude
        for (const id of pageIds) {
          if (select) next.delete(id);
          else next.add(id);
        }
        return next;
      });
    } else {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const id of pageIds) {
          if (select) next.add(id);
          else next.delete(id);
        }
        return next;
      });
    }
  }

  function enableAllMatching() {
    setAllMatching(true);
    setExcludedIds(new Set());
    setSelectedIds(new Set());
  }

  function clearSelection() {
    setAllMatching(false);
    setExcludedIds(new Set());
    setSelectedIds(new Set());
  }

  async function onBulkDelete() {
    if (selectedCount === 0) {
      setConfirmingBulkDelete(false);
      return;
    }
    setBulkBusy(true);
    try {
      const selector = allMatching
        ? { all: true as const, exceptIds: [...excludedIds] }
        : { ids: [...selectedIds] };
      const { deleted } = await bulkDeleteFilesAction(collectionSlug, selector);
      toast.success(tBulk("toastDeleted", { count: deleted }));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tBulk("toastFailed"));
    } finally {
      setBulkBusy(false);
      setConfirmingBulkDelete(false);
      clearSelection();
      await onRowChanged();
    }
  }

  const isEmpty = files.length === 0 && uploading.length === 0;
  const offerSelectAllMatching = pageAllSelected && !allMatching && total > files.length;

  return (
    <section className="grid gap-3">
      <div className="flex min-h-9 items-center justify-between">
        <h2 className="text-base font-medium tracking-[-0.01em]">
          {tDetail("uploadedFilesHeading", { count: total })}
        </h2>
        <div className="flex items-center gap-2">
          {selectedCount > 0 ? (
            <Button
              variant="outline"
              className="text-destructive hover:text-destructive"
              onClick={() => setConfirmingBulkDelete(true)}
              disabled={bulkBusy}
            >
              <Trash2 />
              {tBulk("deleteSelected", { count: selectedCount })}
            </Button>
          ) : null}
          <Button variant="outline" onClick={() => inputRef.current?.click()}>
            {tUpload("openButton")}
          </Button>
        </div>
      </div>

      <input
        ref={inputRef}
        type="file"
        multiple
        accept={ACCEPTED_EXTENSIONS}
        className="sr-only"
        onChange={(e) => {
          void uploadFiles(Array.from(e.target.files ?? []));
          // Reset so picking the same file(s) again re-triggers onChange.
          e.target.value = "";
        }}
      />

      <Card
        onDragEnter={(e) => {
          e.preventDefault();
          setDragActive(true);
        }}
        onDragOver={(e) => {
          e.preventDefault();
          setDragActive(true);
        }}
        onDragLeave={(e) => {
          // Ignore leave events bubbling up from children.
          if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
          setDragActive(false);
        }}
        onDrop={onDrop}
        className={cn(
          "relative transition-colors",
          dragActive && "border-brand bg-brand-muted/30 border-dashed",
        )}
      >
        {isEmpty ? (
          // `invisible` (not unmount) keeps the card height stable while the
          // drag overlay covers it — otherwise the empty card would collapse.
          <CardContent className={cn(dragActive && "invisible")}>
            <EmptyState
              size="sm"
              icon={<FileText className="size-4" strokeWidth={1.5} />}
              title={tPanel("emptyTitle")}
              description={tPanel("emptyDescription")}
            />
          </CardContent>
        ) : (
          <CardContent className="p-0">
            {files.length > 0 ? (
              <div className="border-border flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-4 py-2">
                <Checkbox
                  checked={pageAllSelected}
                  indeterminate={pageSomeSelected}
                  onCheckedChange={toggleSelectPage}
                  aria-label={tBulk("selectAll")}
                />
                <span className="text-muted-foreground text-xs">
                  {selectedCount > 0
                    ? tBulk("selectedCount", { count: selectedCount })
                    : tBulk("selectAll")}
                </span>
                {offerSelectAllMatching ? (
                  <button
                    type="button"
                    onClick={enableAllMatching}
                    className="text-brand text-xs underline-offset-2 hover:underline"
                  >
                    {tBulk("selectAllMatching", { count: total })}
                  </button>
                ) : null}
                {allMatching || selectedCount > 0 ? (
                  <button
                    type="button"
                    onClick={clearSelection}
                    className="text-muted-foreground hover:text-foreground text-xs underline-offset-2 hover:underline"
                  >
                    {tBulk("clearSelection")}
                  </button>
                ) : null}
              </div>
            ) : null}
            <ul className="divide-border divide-y">
              {uploading.map((u) => (
                <UploadingItem key={u.tempId} row={u} />
              ))}
              {files.map((f) => (
                <UploadedFileItem
                  key={f.id}
                  file={f}
                  collectionSlug={collectionSlug}
                  selected={isSelected(f.id)}
                  onToggleSelected={() => toggleSelected(f.id)}
                  onChanged={onRowChanged}
                />
              ))}
            </ul>
          </CardContent>
        )}

        {dragActive ? (
          <div className="bg-brand-muted/40 text-brand absolute inset-0 grid place-items-center rounded-[inherit] text-sm font-medium">
            {tUpload("dropActive")}
          </div>
        ) : null}
      </Card>

      {pageCount > 1 ? (
        <PanelPagination
          page={page}
          pageCount={pageCount}
          onPage={setPage}
          labels={{
            previous: tPag("previous"),
            next: tPag("next"),
            page: (n) => tPag("page", { page: n }),
          }}
        />
      ) : null}

      <ConfirmDialog
        open={confirmingBulkDelete}
        onOpenChange={setConfirmingBulkDelete}
        contentClassName="sm:max-w-sm"
        title={tBulk("confirmTitle", { count: selectedCount })}
        description={tBulk("confirmBody", { count: selectedCount })}
        destructive
        pending={bulkBusy}
        confirmLabel={bulkBusy ? tBulk("deleting") : tBulk("confirm")}
        onConfirm={onBulkDelete}
      />
    </section>
  );
}

function PanelPagination({
  page,
  pageCount,
  onPage,
  labels,
}: {
  page: number;
  pageCount: number;
  onPage: (page: number) => void;
  labels: { previous: string; next: string; page: (page: number) => string };
}) {
  return (
    <Pagination>
      <PaginationContent>
        <PaginationItem>
          <Button variant="ghost" size="sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>
            <ChevronLeft data-icon="inline-start" />
            <span className="hidden sm:inline">{labels.previous}</span>
          </Button>
        </PaginationItem>
        {pageItems(page, pageCount).map((item, index) => (
          <PaginationItem key={`${item}-${index}`}>
            {item === "ellipsis" ? (
              <PaginationEllipsis />
            ) : (
              <Button
                variant={item === page ? "outline" : "ghost"}
                size="icon"
                aria-current={item === page ? "page" : undefined}
                aria-label={labels.page(item)}
                onClick={() => onPage(item)}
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
            disabled={page >= pageCount}
            onClick={() => onPage(page + 1)}
          >
            <span className="hidden sm:inline">{labels.next}</span>
            <ChevronRight data-icon="inline-end" />
          </Button>
        </PaginationItem>
      </PaginationContent>
    </Pagination>
  );
}

function guessMimeFromName(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith(".pdf")) return "application/pdf";
  if (lower.endsWith(".docx"))
    return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  if (lower.endsWith(".md")) return "text/markdown";
  if (lower.endsWith(".txt")) return "text/plain";
  if (lower.endsWith(".csv")) return "text/csv";
  if (lower.endsWith(".xlsx"))
    return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  return "";
}

function UploadingItem({ row }: { row: UploadingRow }) {
  const t = useTranslations("Collections.files.item");
  const tStatus = useTranslations("Collections.files.item.status");
  const tBytes = useTranslations("Collections.files.bytes");

  function formatBytes(bytes: number): string {
    if (bytes < 1024) return tBytes("b", { n: bytes });
    if (bytes < 1024 * 1024) return tBytes("kb", { n: (bytes / 1024).toFixed(1) });
    return tBytes("mb", { n: (bytes / (1024 * 1024)).toFixed(1) });
  }

  return (
    <li className="flex items-center justify-between gap-3 px-4 py-3 opacity-80">
      {/* Spacer keeps in-flight rows aligned with the checkbox column. */}
      <span className="size-4 shrink-0" aria-hidden />
      <div className="grid min-w-0 flex-1 gap-1">
        <span className="truncate text-sm font-medium">{row.name}</span>
        <div className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-xs">
          <Badge variant="soft" className="gap-1">
            <Loader2 className="size-3 animate-spin" aria-hidden />
            {tStatus("uploading")}
          </Badge>
          <span>{formatBytes(row.sizeBytes)}</span>
        </div>
      </div>
      <Button size="icon-sm" variant="ghost" aria-label={t("actionsAriaLabel")} disabled>
        <MoreHorizontal />
      </Button>
    </li>
  );
}

function UploadedFileItem({
  file,
  collectionSlug,
  selected,
  onToggleSelected,
  onChanged,
}: {
  file: UploadedFileRow;
  collectionSlug: string;
  selected: boolean;
  onToggleSelected: () => void;
  onChanged: () => void;
}) {
  const t = useTranslations("Collections.files.item");
  const tBytes = useTranslations("Collections.files.bytes");
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  async function onDelete() {
    setBusy(true);
    try {
      await deleteFileAction(collectionSlug, file.id);
      toast.success(t("toastRemoved", { name: file.name }));
      onChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastDeleteFailed"));
    } finally {
      setBusy(false);
      setConfirmingDelete(false);
    }
  }

  async function onReingest() {
    setBusy(true);
    try {
      await reingestFileAction(collectionSlug, file.id);
      toast.success(t("toastReQueued", { name: file.name }));
      onChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastReingestFailed"));
    } finally {
      setBusy(false);
    }
  }

  function formatBytes(bytes: number): string {
    if (bytes < 1024) return tBytes("b", { n: bytes });
    if (bytes < 1024 * 1024) return tBytes("kb", { n: (bytes / 1024).toFixed(1) });
    return tBytes("mb", { n: (bytes / (1024 * 1024)).toFixed(1) });
  }

  const downloadHref = `/api/collections/${collectionSlug}/files/${file.id}/download`;
  // Tabular files preview their stored schema + sample rows instead of
  // extracted markdown, so readiness is the only gate.
  const previewable = file.status === "ready";
  const tabularRowCount =
    file.tabularMetadata?.sheets.reduce((sum, s) => sum + s.rowCount, 0) ?? null;

  return (
    <li className="flex items-center justify-between gap-3 px-4 py-3">
      <Checkbox
        checked={selected}
        onCheckedChange={onToggleSelected}
        aria-label={t("selectAria", { name: file.name })}
      />
      <div className="grid min-w-0 flex-1 gap-1">
        <button
          type="button"
          onClick={() => setPreviewOpen(true)}
          disabled={!previewable}
          className="hover:text-brand truncate text-left text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60"
          title={previewable ? t("previewTitle") : t("previewUnavailable")}
        >
          {file.name}
        </button>
        <div className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-xs">
          <FileStatusBadge status={file.status} error={file.error} />
          {tabularRowCount !== null ? (
            <Badge variant="outline">{t("tabular", { rows: tabularRowCount })}</Badge>
          ) : null}
          {file.pageCount !== null ? <span>{t("pages", { count: file.pageCount })}</span> : null}
          <span>{formatBytes(file.sizeBytes)}</span>
          <RelativeTime date={file.createdAt} />
        </div>
        {file.status === "failed" && file.error ? (
          <p className="text-destructive truncate text-xs" title={file.error}>
            {file.error}
          </p>
        ) : null}
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={t("actionsAriaLabel")}
              disabled={busy}
            >
              <MoreHorizontal />
            </Button>
          }
        />
        <DropdownMenuContent align="end">
          <DropdownMenuItem render={<a href={downloadHref} target="_blank" rel="noreferrer" />}>
            <Download />
            {t("download")}
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={onReingest}
            disabled={busy || file.status === "queued" || file.status === "processing"}
          >
            <RefreshCw />
            {t("reingest")}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            onClick={() => setConfirmingDelete(true)}
            disabled={busy}
          >
            <Trash2 />
            {t("delete")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <FilePreviewDialog
        collectionSlug={collectionSlug}
        file={{ id: file.id, name: file.name }}
        open={previewOpen}
        onOpenChange={setPreviewOpen}
      />

      <ConfirmDialog
        open={confirmingDelete}
        onOpenChange={setConfirmingDelete}
        contentClassName="sm:max-w-sm"
        title={t("deleteDialog.title")}
        description={t.rich("deleteDialog.body", {
          name: file.name,
          code: (chunks) => <code>{chunks}</code>,
        })}
        destructive
        pending={busy}
        confirmLabel={busy ? t("deleteDialog.deleting") : t("delete")}
        onConfirm={onDelete}
      />
    </li>
  );
}

function RelativeTime({ date }: { date: Date | string }) {
  const t = useTranslations("Collections.files.item.relative");
  // Mount-time snapshot — same behavior as the pre-i18n version which called
  // Date.now() in render. Re-snapshots once on mount; component re-renders on
  // panel polling refresh through the parent.
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    // Snapshot the current time once on mount (and whenever the row's date
    // changes). The intentional setState-in-effect dodges SSR hydration
    // mismatch — server can't know the client's `Date.now()`.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setNow(Date.now());
  }, [date]);
  if (now === null) return <span />;
  const ms = now - new Date(date).getTime();
  const min = Math.floor(ms / 60_000);
  if (min < 1) return <span>{t("justNow")}</span>;
  if (min < 60) return <span>{t("minutesAgo", { minutes: min })}</span>;
  const h = Math.floor(min / 60);
  if (h < 24) return <span>{t("hoursAgo", { hours: h })}</span>;
  const d = Math.floor(h / 24);
  return <span>{t("daysAgo", { days: d })}</span>;
}

function FileStatusBadge({
  status,
  error,
}: {
  status: UploadedFileRow["status"];
  error: string | null;
}) {
  const t = useTranslations("Collections.files.item.status");
  if (status === "ready") return <Badge variant="success">{t("ready")}</Badge>;
  if (status === "failed")
    return (
      <Badge variant="destructive" title={error ?? undefined}>
        {t("failed")}
      </Badge>
    );
  if (status === "processing") return <Badge variant="soft">{t("processing")}</Badge>;
  return (
    <Badge variant="outline" className="text-muted-foreground">
      {t("queued")}
    </Badge>
  );
}
