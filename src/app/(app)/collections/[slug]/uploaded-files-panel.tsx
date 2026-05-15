"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Download, FileText, MoreHorizontal, RefreshCw, Trash2 } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { EmptyState } from "@/components/ui/empty-state";
import {
  deleteFileAction,
  listFilesForCollectionAction,
  reingestFileAction,
} from "@/app/actions/uploaded-files";
import { UploadFileDialog } from "./upload-file-dialog";
import { FilePreviewDialog } from "./file-preview-dialog";

type UploadedFileRow = Awaited<ReturnType<typeof listFilesForCollectionAction>>[number];

/**
 * Live-updating panel of files attached to a Collection.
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
  const [files, setFiles] = useState<UploadedFileRow[]>(initialFiles);
  // Re-seed from the server snapshot whenever the page re-renders (e.g. after
  // `router.refresh()` on upload / delete / re-ingest). Without this the
  // useState would freeze at first-mount and ignore subsequent server data.
  // Pattern: store-previous-prop, then conditional setState during render —
  // see https://react.dev/reference/react/useState#storing-information-from-previous-renders
  const [seedRef, setSeedRef] = useState(initialFiles);
  if (seedRef !== initialFiles) {
    setSeedRef(initialFiles);
    setFiles(initialFiles);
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

  return (
    <section className="grid gap-3">
      <div className="flex items-baseline justify-between">
        <h2 className="text-base font-medium tracking-[-0.01em]">
          Uploaded files ({files.length})
        </h2>
        <UploadFileDialog collectionSlug={collectionSlug} />
      </div>
      {files.length === 0 ? (
        <Card>
          <CardContent>
            <EmptyState
              size="sm"
              icon={<FileText className="size-4" strokeWidth={1.5} />}
              title="No files yet"
              description="Upload a PDF, DOCX, Markdown, or plain text file. It gets chunked, embedded, and surfaces through search_knowledge alongside crawled pages."
            />
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className="p-0">
            <ul className="divide-border divide-y">
              {files.map((f) => (
                <UploadedFileItem key={f.id} file={f} collectionSlug={collectionSlug} />
              ))}
            </ul>
          </CardContent>
        </Card>
      )}
    </section>
  );
}

function UploadedFileItem({
  file,
  collectionSlug,
}: {
  file: UploadedFileRow;
  collectionSlug: string;
}) {
  const router = useRouter();
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  async function onDelete() {
    setBusy(true);
    try {
      await deleteFileAction(collectionSlug, file.id);
      toast.success(`Removed ${file.name}`);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Delete failed");
    } finally {
      setBusy(false);
      setConfirmingDelete(false);
    }
  }

  async function onReingest() {
    setBusy(true);
    try {
      await reingestFileAction(collectionSlug, file.id);
      toast.success(`Re-queued ${file.name}`);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Re-ingest failed");
    } finally {
      setBusy(false);
    }
  }

  const downloadHref = `/api/collections/${collectionSlug}/files/${file.id}/download`;
  const previewable = file.status === "ready";

  return (
    <li className="flex items-center justify-between gap-3 px-4 py-3">
      <div className="grid min-w-0 flex-1 gap-1">
        <button
          type="button"
          onClick={() => setPreviewOpen(true)}
          disabled={!previewable}
          className="hover:text-brand truncate text-left text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60"
          title={
            previewable ? "Preview extracted markdown" : `Preview available once status is ready`
          }
        >
          {file.name}
        </button>
        <div className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-xs">
          <FileStatusBadge status={file.status} error={file.error} />
          {file.pageCount !== null ? <span>{file.pageCount} pages</span> : null}
          <span>{formatBytes(file.sizeBytes)}</span>
          <span>{formatRelative(file.createdAt)}</span>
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
            <Button size="icon-sm" variant="ghost" aria-label="File actions" disabled={busy}>
              <MoreHorizontal />
            </Button>
          }
        />
        <DropdownMenuContent align="end">
          <DropdownMenuItem render={<a href={downloadHref} target="_blank" rel="noreferrer" />}>
            <Download />
            Download
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={onReingest}
            disabled={busy || file.status === "queued" || file.status === "processing"}
          >
            <RefreshCw />
            Re-ingest
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            onClick={() => setConfirmingDelete(true)}
            disabled={busy}
          >
            <Trash2 />
            Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <FilePreviewDialog
        collectionSlug={collectionSlug}
        file={{ id: file.id, name: file.name }}
        open={previewOpen}
        onOpenChange={setPreviewOpen}
      />

      <Dialog open={confirmingDelete} onOpenChange={setConfirmingDelete}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Delete this file?</DialogTitle>
            <DialogDescription>
              <code>{file.name}</code> will be removed from the Collection. Its chunks and
              embeddings cascade out, and the stored file is deleted from object storage. This
              cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setConfirmingDelete(false)} disabled={busy}>
              Cancel
            </Button>
            <Button variant="destructive" onClick={onDelete} disabled={busy}>
              {busy ? "Deleting…" : "Delete"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </li>
  );
}

function FileStatusBadge({
  status,
  error,
}: {
  status: UploadedFileRow["status"];
  error: string | null;
}) {
  if (status === "ready") return <Badge variant="success">ready</Badge>;
  if (status === "failed")
    return (
      <Badge variant="destructive" title={error ?? undefined}>
        failed
      </Badge>
    );
  if (status === "processing") return <Badge variant="soft">processing</Badge>;
  return (
    <Badge variant="outline" className="text-muted-foreground">
      queued
    </Badge>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatRelative(date: Date | string): string {
  const ms = Date.now() - new Date(date).getTime();
  const min = Math.floor(ms / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min}m ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  return `${d}d ago`;
}
