"use client";

/**
 * "Files in this session" — a read-only viewer of files that have been
 * ingested into the current playground session (the `list_files` tool's
 * output). Files land here after the operator runs the server's ingest tool
 * on a staged temp URL (see the "Temp uploads" panel + the tool dialog) — this
 * panel never uploads or ingests, matching the real wire flow where ingestion
 * is the tool's job.
 *
 * While any file is still `queued`/`processing` the list auto-refreshes so the
 * operator watches the status advance to `ready`/`failed` without reloading.
 */
import { useCallback, useEffect, useState, useTransition } from "react";
import { ChevronDown, Copy, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ConfirmDialog } from "@/components/ui/form-dialog";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { usePlaygroundSession } from "@/app/[locale]/(app)/_components/playground-session-context";
import {
  deleteFileInPlaygroundAction,
  listFilesInPlaygroundAction,
} from "@/app/actions/tool-playground";

type FileRow = {
  file_id: string;
  name: string;
  mime_type: string;
  size_bytes: number;
  status: "queued" | "processing" | "ready" | "failed";
  expires_at: string | null;
};

/** Re-poll cadence while any file is still being ingested. */
const PROCESSING_POLL_MS = 2000;

export function PlaygroundFilesPanel({ serverSlug }: { serverSlug: string }) {
  const t = useTranslations("McpServers.playground.files");
  const tCommon = useTranslations("Common");
  const ctx = usePlaygroundSession();
  const sessionId = ctx?.sessionId ?? "";
  const filesNonce = ctx?.filesNonce ?? 0;

  const [files, setFiles] = useState<FileRow[]>([]);
  const [confirmFileId, setConfirmFileId] = useState<string | null>(null);
  const [, startTransition] = useTransition();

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
    // Load on mount, whenever the session id changes, and whenever the chat
    // signals a possible change (`filesNonce`) — e.g. it ingested a file in
    // the shared session. setState inside the effect is the canonical pattern
    // for "fetch data on mount"; the rule exists to flag accidental cascading
    // renders, not legitimate loads.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh();
  }, [refresh, filesNonce]);

  useEffect(() => {
    // Ingestion (download → embed → transcribe) runs in a worker, so a file
    // can sit in `queued`/`processing` for a while after the ingest tool
    // returns. Poll until everything is terminal so the badge tracks reality.
    const pending = files.some((f) => f.status === "queued" || f.status === "processing");
    if (!pending) return;
    const id = setTimeout(() => void refresh(), PROCESSING_POLL_MS);
    return () => clearTimeout(id);
  }, [files, refresh]);

  function copy(value: string, label: string) {
    void navigator.clipboard.writeText(value);
    toast.success(t("copied", { label }));
  }

  function doDelete(fileId: string) {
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
      <div className="grid gap-1">
        <h3 className="text-[14px] font-medium tracking-[-0.005em]">{t("title")}</h3>
        <p className="text-muted-foreground text-[11px] leading-snug">{t("viewerHint")}</p>
      </div>

      <div className="min-w-0">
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
                      onClick={() => setConfirmFileId(f.file_id)}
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
      <ConfirmDialog
        open={confirmFileId !== null}
        onOpenChange={(o) => {
          if (!o) setConfirmFileId(null);
        }}
        title={t("deleteAriaLabel")}
        description={t("confirmDelete")}
        confirmLabel={tCommon("delete")}
        onConfirm={() => {
          const id = confirmFileId;
          setConfirmFileId(null);
          if (id) doDelete(id);
        }}
        destructive
      />
    </div>
  );
}
