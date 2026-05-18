"use client";

/**
 * "Files in this session" — playground affordance that mirrors the prod
 * wire shape. One click does what eneo + an LLM do in two:
 *
 *   1. Pick a file. Hit Upload.
 *   2. Server-side: bytes get staged via `performStagedUpload` (same path
 *      `POST /api/uploads` uses), then `ingest_urls` runs against the
 *      resulting URL — copying the bytes into the current playground
 *      session's MCP scope and one-shot-deleting the staged row.
 *   3. The list refreshes via `list_files` — operators see the composite
 *      file_id, status, name, expiry. Copy/delete affordances per row.
 *
 * Every file shown here is session-scoped (host-scoped uploads retired
 * along with the old `/api/files` direct path).
 */
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { Copy, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { usePlaygroundSession } from "@/app/(app)/_components/playground-session-context";
import {
  deleteFileInPlaygroundAction,
  listFilesInPlaygroundAction,
  uploadAndIngestForPlaygroundAction,
} from "@/app/actions/tool-playground";

type FileRow = {
  file_id: string;
  name: string;
  mime_type: string;
  size_bytes: number;
  status: "queued" | "processing" | "ready" | "failed";
  expires_at: string | null;
};

export function PlaygroundFilesPanel({ serverSlug }: { serverSlug: string }) {
  const ctx = usePlaygroundSession();
  const sessionId = ctx?.sessionId ?? "";

  const [files, setFiles] = useState<FileRow[]>([]);
  const [uploading, setUploading] = useState(false);
  const [, startTransition] = useTransition();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const refresh = useCallback(async () => {
    if (!sessionId) return;
    try {
      const rows = await listFilesInPlaygroundAction(serverSlug, sessionId);
      setFiles(
        rows.map((r) => ({
          file_id: r.file_id,
          name: r.name,
          mime_type: r.mime_type,
          size_bytes: r.size_bytes,
          status: r.status,
          expires_at: r.expires_at ? new Date(r.expires_at).toISOString() : null,
        })),
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to list files");
    }
  }, [serverSlug, sessionId]);

  useEffect(() => {
    // Load on mount + whenever the session id changes. setState inside the
    // effect is the canonical pattern for "fetch data on mount"; the rule
    // exists to flag accidental cascading renders, not legitimate loads.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh();
  }, [refresh]);

  async function onUpload(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (uploading) return;
    if (!sessionId) {
      toast.error("No playground session — open the server detail page first");
      return;
    }
    const form = e.currentTarget;
    const fileField = (form.elements.namedItem("file") as HTMLInputElement)?.files?.[0];
    if (!fileField) {
      toast.error("Pick a file first");
      return;
    }
    setUploading(true);
    try {
      const fd = new FormData();
      fd.set("file", fileField);
      const { ingest } = await uploadAndIngestForPlaygroundAction(fd, serverSlug, sessionId);
      if (ingest.isError) {
        toast.error(`Ingest failed: ${ingest.text.slice(0, 200)}`);
      } else {
        toast.success(`Uploaded + ingested — ${fileField.name}`);
      }
      if (fileInputRef.current) fileInputRef.current.value = "";
      void refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setUploading(false);
    }
  }

  function copy(value: string, label: string) {
    void navigator.clipboard.writeText(value);
    toast.success(`${label} copied`);
  }

  function onDelete(fileId: string) {
    if (!confirm("Delete this file? Cannot be undone.")) return;
    startTransition(async () => {
      try {
        await deleteFileInPlaygroundAction(serverSlug, sessionId, fileId);
        toast.success("File deleted");
        void refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Delete failed");
      }
    });
  }

  return (
    <div className="border-border bg-card ring-foreground/10 grid gap-3 rounded-xl px-4 py-3 ring-1">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-[14px] font-medium tracking-[-0.005em]">Files in this session</h3>
        <span className="text-muted-foreground text-[11px]">
          Stages bytes, then runs `ingest_urls` — same path eneo + an LLM take.
        </span>
      </div>

      <form onSubmit={onUpload} className="grid gap-2">
        <div className="flex items-end gap-2">
          <div className="grid flex-1 gap-1.5">
            <Label htmlFor="playground-upload-file" className="text-[11px]">
              File
            </Label>
            <Input
              id="playground-upload-file"
              name="file"
              type="file"
              ref={fileInputRef}
              disabled={uploading}
            />
          </div>
          <Button type="submit" size="sm" disabled={uploading || !sessionId}>
            <Upload className="size-3.5" />
            {uploading ? "Uploading…" : "Upload"}
          </Button>
        </div>
        <p className="text-muted-foreground text-[11px]">
          The file is staged and ingested into the current playground session in one round-trip.
        </p>
      </form>

      <div className="border-border-subtle border-t pt-3">
        {files.length === 0 ? (
          <p className="text-muted-foreground py-2 text-center text-[12px] italic">
            No files yet. Upload one above.
          </p>
        ) : (
          <ul className="grid gap-2">
            {files.map((f) => (
              <li
                key={f.file_id}
                className="border-border-subtle bg-surface-1 grid gap-1 rounded-md border px-3 py-2"
              >
                <div className="flex items-center justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate text-[13px] font-medium">{f.name}</span>
                    <Badge
                      variant={f.status === "ready" ? "soft" : "outline"}
                      className="font-mono text-[10px]"
                    >
                      {f.status}
                    </Badge>
                  </div>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    onClick={() => onDelete(f.file_id)}
                    aria-label="Delete file"
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
                <div className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px]">
                  <span className="truncate">file_id: {f.file_id}</span>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    onClick={() => copy(f.file_id, "file_id")}
                    aria-label="Copy file_id"
                  >
                    <Copy className="size-3" />
                  </Button>
                  <span>·</span>
                  <span>
                    {f.size_bytes.toLocaleString()} bytes · {f.mime_type}
                  </span>
                  <span>·</span>
                  <span>
                    {f.expires_at
                      ? `expires ${new Date(f.expires_at).toLocaleString()}`
                      : "no expiry"}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
