"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Upload } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { uploadFileAction } from "@/app/actions/uploaded-files";

/**
 * Single-file multipart upload. Multiple files = multiple sequential uploads
 * (keeps the endpoint simple and gives per-file error reporting).
 *
 * After a successful POST the dialog closes and the parent panel's polling
 * loop picks up the new `queued` row + watches it through `processing` →
 * `ready` | `failed`.
 */
const ACCEPTED_MIME_TYPES = [
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "text/markdown",
  "text/plain",
];
const ACCEPTED_EXTENSIONS = ".pdf,.docx,.md,.txt";

export function UploadFileDialog({ collectionSlug }: { collectionSlug: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [uploading, setUploading] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  function close() {
    setOpen(false);
    setTimeout(() => {
      setFile(null);
      setDragActive(false);
    }, 200);
  }

  function onPick(picked: File | null) {
    if (!picked) {
      setFile(null);
      return;
    }
    // Browser-side MIME hint can be empty for .md — fall back to extension.
    const mime = picked.type || guessMimeFromName(picked.name);
    if (!ACCEPTED_MIME_TYPES.includes(mime)) {
      toast.error(`Unsupported file type: ${mime || "unknown"}. Supported: PDF, DOCX, MD, TXT.`);
      return;
    }
    setFile(picked);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!file) return;
    setUploading(true);
    try {
      const form = new FormData();
      form.append("file", file);
      await uploadFileAction(collectionSlug, form);
      toast.success(`Uploaded ${file.name}. Processing in background…`);
      router.refresh();
      close();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setUploading(false);
    }
  }

  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}>
        + Upload file
      </Button>
      <Dialog open={open} onOpenChange={(o) => (o ? setOpen(o) : close())}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Upload file</DialogTitle>
            <DialogDescription>
              PDF, DOCX, Markdown, or plain text. The file is chunked + embedded against the
              Collection&apos;s pinned embedding model and becomes searchable through{" "}
              <code>search_knowledge</code> alongside crawled pages.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={onSubmit} className="grid gap-4">
            <label
              htmlFor="file-input"
              onDragEnter={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragOver={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragActive(false);
                const dropped = e.dataTransfer.files?.[0] ?? null;
                onPick(dropped);
              }}
              className={cn(
                "border-border bg-muted/30 hover:border-brand/60 grid cursor-pointer place-items-center rounded-md border border-dashed px-6 py-8 text-center transition-colors",
                dragActive && "border-brand bg-brand-muted/30",
              )}
            >
              <input
                id="file-input"
                ref={inputRef}
                type="file"
                accept={ACCEPTED_EXTENSIONS}
                className="sr-only"
                onChange={(e) => onPick(e.target.files?.[0] ?? null)}
              />
              <Upload aria-hidden className="text-muted-foreground mb-2 size-5" strokeWidth={1.5} />
              {file ? (
                <div className="grid gap-1">
                  <span className="font-medium">{file.name}</span>
                  <span className="text-muted-foreground font-mono text-xs">
                    {formatBytes(file.size)} · {file.type || guessMimeFromName(file.name)}
                  </span>
                </div>
              ) : (
                <div className="grid gap-1">
                  <span className="text-sm">Drop a file here or click to choose</span>
                  <span className="text-muted-foreground text-xs">PDF · DOCX · MD · TXT</span>
                </div>
              )}
            </label>

            <DialogFooter>
              <Button type="button" variant="ghost" onClick={close} disabled={uploading}>
                Cancel
              </Button>
              <Button type="submit" disabled={!file || uploading}>
                {uploading ? "Uploading…" : "Upload"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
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

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
