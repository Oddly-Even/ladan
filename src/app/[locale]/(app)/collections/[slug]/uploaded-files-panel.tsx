"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Download, FileText, Loader2, MoreHorizontal, RefreshCw, Trash2 } from "lucide-react";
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
import { EmptyState } from "@/components/ui/empty-state";
import { cn } from "@/lib/utils";
import {
  deleteFileAction,
  listFilesForCollectionAction,
  reingestFileAction,
  uploadFileAction,
} from "@/app/actions/uploaded-files";
import { FilePreviewDialog } from "./file-preview-dialog";

type UploadedFileRow = Awaited<ReturnType<typeof listFilesForCollectionAction>>[number];

/** Client-only optimistic row shown while a file's multipart POST is in flight. */
type UploadingRow = { tempId: string; name: string; sizeBytes: number };

// Accepted upload types. The browser's MIME hint can be empty (notably for .md),
// so we also map by extension via `guessMimeFromName`.
const ACCEPTED_MIME_TYPES = [
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "text/markdown",
  "text/plain",
];
const ACCEPTED_EXTENSIONS = ".pdf,.docx,.md,.txt";

/**
 * Live-updating panel of files attached to a Collection.
 *
 * The whole panel is a dropzone: drop one or more files anywhere on it, or
 * click "+ Ladda upp fil" to multi-select from the OS picker. Each file is
 * uploaded with its own multipart POST (sequential — keeps the endpoint simple
 * and gives per-file error reporting); an optimistic "uploading" row renders
 * immediately and is replaced by the real `queued` row once the panel's polling
 * loop picks it up.
 *
 * Polling strategy: 3s while any row is `queued`/`processing`, 30s otherwise
 * (covers the case of a new upload arriving from another tab). The client
 * fetches the full list each tick rather than per-row to keep the request
 * count bounded — file counts per Collection are operator-sized.
 */
export function UploadedFilesPanel({
  collectionSlug,
  initialFiles,
}: {
  collectionSlug: string;
  initialFiles: UploadedFileRow[];
}) {
  const tDetail = useTranslations("Collections.detail");
  const tPanel = useTranslations("Collections.files.panel");
  const tUpload = useTranslations("Collections.files.upload");
  const tBulk = useTranslations("Collections.files.bulk");
  const router = useRouter();
  const [files, setFiles] = useState<UploadedFileRow[]>(initialFiles);
  const [uploading, setUploading] = useState<UploadingRow[]>([]);
  const [dragActive, setDragActive] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [confirmingBulkDelete, setConfirmingBulkDelete] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  // Monotonic counter for temp row ids — Math.random()/Date.now() are avoided so
  // SSR and the lint rules stay happy; uniqueness within a session is enough.
  const tempIdRef = useRef(0);

  // Re-seed from the server snapshot whenever the page re-renders (e.g. after
  // `router.refresh()` on upload / delete / re-ingest). Without this the
  // useState would freeze at first-mount and ignore subsequent server data.
  // Pattern: store-previous-prop, then conditional setState during render —
  // see https://react.dev/reference/react/useState#storing-information-from-previous-renders
  const [seedRef, setSeedRef] = useState(initialFiles);
  if (seedRef !== initialFiles) {
    setSeedRef(initialFiles);
    setFiles(initialFiles);
    // The refreshed snapshot already contains the just-uploaded rows (as
    // `queued`), so drop the optimistic placeholders in the same render —
    // an atomic swap rather than removing them one-by-one mid-batch.
    setUploading([]);
  }

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    async function tick() {
      try {
        const next = await listFilesForCollectionAction(collectionSlug);
        if (cancelled) return;
        setFiles(next);
        const hasActive = next.some((f) => f.status === "queued" || f.status === "processing");
        timer = setTimeout(tick, hasActive ? 3_000 : 30_000);
      } catch {
        if (cancelled) return;
        timer = setTimeout(tick, 30_000);
      }
    }
    timer = setTimeout(tick, 5_000);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [collectionSlug]);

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

    setUploading((prev) => [...prev, ...accepted.map((a) => a.row)]);

    // Sequential — no thundering herd of multipart POSTs. A single toast tracks
    // the batch (`done/total`) instead of one toast per file; each temp row is
    // removed as its upload resolves.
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
        // Placeholder rows stay put until the refreshed snapshot swaps them out
        // (see the re-seed block) — only the progress toast advances per file.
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

    // Let the server snapshot + polling loop take over watching the new rows
    // through queued → processing → ready/failed.
    router.refresh();
  }

  function onDrop(e: React.DragEvent) {
    e.preventDefault();
    setDragActive(false);
    void uploadFiles(Array.from(e.dataTransfer.files ?? []));
  }

  function toggleSelected(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  // Only ids that still exist count — stale selections (deleted elsewhere /
  // pruned by polling) are ignored rather than tracked separately.
  const selectedExisting = files.filter((f) => selectedIds.has(f.id)).map((f) => f.id);
  const selectedCount = selectedExisting.length;
  const allSelected = files.length > 0 && selectedCount === files.length;
  const someSelected = selectedCount > 0 && !allSelected;

  function toggleSelectAll() {
    setSelectedIds(allSelected ? new Set() : new Set(files.map((f) => f.id)));
  }

  async function onBulkDelete() {
    if (selectedExisting.length === 0) {
      setConfirmingBulkDelete(false);
      return;
    }
    setBulkBusy(true);
    let failed = 0;
    for (const id of selectedExisting) {
      try {
        await deleteFileAction(collectionSlug, id);
      } catch {
        failed += 1;
      }
    }
    const ok = selectedExisting.length - failed;
    if (failed === 0) toast.success(tBulk("toastDeleted", { count: ok }));
    else toast.error(tBulk("toastFailed", { count: failed }));
    setBulkBusy(false);
    setConfirmingBulkDelete(false);
    setSelectedIds(new Set());
    router.refresh();
  }

  const isEmpty = files.length === 0 && uploading.length === 0;

  return (
    <section className="grid gap-3">
      <div className="flex min-h-9 items-center justify-between">
        <h2 className="text-base font-medium tracking-[-0.01em]">
          {tDetail("uploadedFilesHeading", { count: files.length })}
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
              <div className="border-border flex items-center gap-3 border-b px-4 py-2">
                <Checkbox
                  checked={allSelected}
                  indeterminate={someSelected}
                  onCheckedChange={toggleSelectAll}
                  aria-label={tBulk("selectAll")}
                />
                <span className="text-muted-foreground text-xs">
                  {selectedCount > 0
                    ? tBulk("selectedCount", { count: selectedCount })
                    : tBulk("selectAll")}
                </span>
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
                  selected={selectedIds.has(f.id)}
                  onToggleSelected={() => toggleSelected(f.id)}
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

function guessMimeFromName(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith(".pdf")) return "application/pdf";
  if (lower.endsWith(".docx"))
    return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  if (lower.endsWith(".md")) return "text/markdown";
  if (lower.endsWith(".txt")) return "text/plain";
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
}: {
  file: UploadedFileRow;
  collectionSlug: string;
  selected: boolean;
  onToggleSelected: () => void;
}) {
  const t = useTranslations("Collections.files.item");
  const tBytes = useTranslations("Collections.files.bytes");
  const router = useRouter();
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  async function onDelete() {
    setBusy(true);
    try {
      await deleteFileAction(collectionSlug, file.id);
      toast.success(t("toastRemoved", { name: file.name }));
      router.refresh();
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
      router.refresh();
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
  const previewable = file.status === "ready";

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
