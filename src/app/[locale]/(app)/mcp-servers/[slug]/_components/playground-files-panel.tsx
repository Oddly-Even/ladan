"use client";

/**
 * "Files in this session" — playground affordance that mirrors the prod
 * wire shape. One click does what a chat host + an LLM do in two:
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
import { ChevronDown, Copy, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { usePlaygroundSession } from "@/app/[locale]/(app)/_components/playground-session-context";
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
  const t = useTranslations("McpServers.playground.files");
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
      toast.error(err instanceof Error ? err.message : t("listFailed"));
    }
  }, [serverSlug, sessionId, t]);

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
      toast.error(t("noSession"));
      return;
    }
    const form = e.currentTarget;
    const fileField = (form.elements.namedItem("file") as HTMLInputElement)?.files?.[0];
    if (!fileField) {
      toast.error(t("pickFileFirst"));
      return;
    }
    setUploading(true);
    try {
      const fd = new FormData();
      fd.set("file", fileField);
      const { ingest } = await uploadAndIngestForPlaygroundAction(fd, serverSlug, sessionId);
      if (ingest.isError) {
        toast.error(t("ingestFailed", { error: ingest.text.slice(0, 200) }));
      } else {
        toast.success(t("uploadedAndIngested", { name: fileField.name }));
      }
      if (fileInputRef.current) fileInputRef.current.value = "";
      void refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("uploadFailed"));
    } finally {
      setUploading(false);
    }
  }

  function copy(value: string, label: string) {
    void navigator.clipboard.writeText(value);
    toast.success(t("copied", { label }));
  }

  function onDelete(fileId: string) {
    if (!confirm(t("confirmDelete"))) return;
    startTransition(async () => {
      try {
        await deleteFileInPlaygroundAction(serverSlug, sessionId, fileId);
        toast.success(t("fileDeleted"));
        void refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("deleteFailed"));
      }
    });
  }

  return (
    <div className="border-border bg-card ring-foreground/10 grid min-w-0 gap-3 rounded-xl px-4 py-3 ring-1">
      <h3 className="text-[14px] font-medium tracking-[-0.005em]">{t("title")}</h3>

      <form onSubmit={onUpload} className="grid min-w-0 gap-2">
        <div className="grid gap-1.5">
          <Label htmlFor="playground-upload-file" className="text-[11px]">
            {t("fileLabel")}
          </Label>
          <Input
            id="playground-upload-file"
            name="file"
            type="file"
            ref={fileInputRef}
            disabled={uploading}
            className="min-w-0"
          />
        </div>
        <Button type="submit" size="sm" disabled={uploading || !sessionId} className="w-full">
          <Upload className="size-3.5" />
          {uploading ? t("uploading") : t("upload")}
        </Button>
        <p className="text-muted-foreground text-[11px] leading-snug">{t("uploadFootnote")}</p>
      </form>

      <div className="border-border-subtle min-w-0 border-t pt-3">
        {files.length === 0 ? (
          <p className="text-muted-foreground py-2 text-center text-[12px] italic">{t("empty")}</p>
        ) : (
          <ul className="grid gap-2">
            {files.map((f) => (
              <li key={f.file_id}>
                <Collapsible className="border-border-subtle bg-surface-1 rounded-md border">
                  <div className="flex items-center gap-1 px-2 py-1.5">
                    <CollapsibleTrigger className="text-muted-foreground hover:text-foreground inline-flex size-6 shrink-0 items-center justify-center rounded transition-colors [&[data-panel-open]>svg]:rotate-180">
                      <ChevronDown className="size-3.5 transition-transform" />
                    </CollapsibleTrigger>
                    <p className="w-0 flex-1 truncate text-[12px] font-medium">{f.name}</p>
                    <Badge
                      variant={f.status === "ready" ? "soft" : "outline"}
                      className="shrink-0 font-mono text-[10px]"
                    >
                      {f.status}
                    </Badge>
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      onClick={() => onDelete(f.file_id)}
                      aria-label={t("deleteAriaLabel")}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </div>
                  <CollapsibleContent>
                    <div className="text-muted-foreground border-border-subtle grid gap-1.5 border-t px-3 py-2 font-mono text-[11px]">
                      <div className="flex items-center gap-1">
                        <span className="w-0 flex-1 truncate">file_id: {f.file_id}</span>
                        <Button
                          type="button"
                          size="icon-sm"
                          variant="ghost"
                          className="shrink-0"
                          onClick={() => copy(f.file_id, "file_id")}
                          aria-label={t("copyFileIdAriaLabel")}
                        >
                          <Copy className="size-3" />
                        </Button>
                      </div>
                      <span>
                        {t("bytesLabel", { bytes: f.size_bytes.toLocaleString() })} · {f.mime_type}
                      </span>
                      {f.expires_at ? (
                        <span>
                          {t("expires", { date: new Date(f.expires_at).toLocaleString() })}
                        </span>
                      ) : null}
                    </div>
                  </CollapsibleContent>
                </Collapsible>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
