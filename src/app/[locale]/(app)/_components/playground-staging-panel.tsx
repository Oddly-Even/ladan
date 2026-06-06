"use client";

/**
 * "Temp uploads" — the generic, byte-transport half of the playground file
 * flow. Uploading here only *stages* the file (`POST /api/uploads` tier) and
 * hands back a temp `/api/uploads/{id}` URL; it never ingests. The operator
 * then copies that URL into any tool that accepts a URL input (e.g. the
 * server's ingest tool) and runs it — exactly what a real MCP host does when
 * it piggybacks on Ladan for temp uploads.
 *
 * Staged files are server/session-agnostic and TTL'd, so the list here is just
 * what was staged this visit (there is no "list staged" API — none is needed).
 */
import { useRef, useState } from "react";
import { Copy, Upload } from "lucide-react";
import { toast } from "sonner";
import { useFormatter, useTranslations } from "next-intl";

import { uploadToStagingAction } from "@/app/actions/tool-playground";
import { usePlaygroundSession } from "@/app/[locale]/(app)/_components/playground-session-context";

export function PlaygroundStagingPanel({ apiKeyId }: { apiKeyId?: string } = {}) {
  const t = useTranslations("McpServers.playground.staging");
  const format = useFormatter();

  // The staged list lives on the shared session context so files staged here
  // and files attached in the chat appear in one place.
  const session = usePlaygroundSession();
  const staged = session?.stagedFiles ?? [];
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  async function onFileSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (uploading) return;
    setUploading(true);
    try {
      const fd = new FormData();
      fd.set("file", file);
      const result = await uploadToStagingAction(fd, apiKeyId);
      session?.addStagedFiles([result]);
      toast.success(t("uploaded", { name: file.name }));
      if (fileInputRef.current) fileInputRef.current.value = "";
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("uploadFailed"));
    } finally {
      setUploading(false);
    }
  }

  function copyUrl(url: string) {
    void navigator.clipboard.writeText(url);
    toast.success(t("copied"));
  }

  return (
    <div className="border-border bg-card ring-foreground/10 grid min-w-0 gap-3 rounded-xl px-4 py-3 ring-1">
      <div className="grid gap-1">
        <h3 className="text-[14px] font-medium tracking-[-0.005em]">{t("title")}</h3>
        <p className="text-muted-foreground text-[11px] leading-snug">{t("hint")}</p>
      </div>

      <div>
        <input
          type="file"
          ref={fileInputRef}
          className="sr-only"
          onChange={onFileSelected}
          disabled={uploading}
        />
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={uploading}
          className="border-border-subtle hover:border-border hover:bg-muted/50 flex w-full cursor-pointer flex-col items-center gap-1 rounded-lg border border-dashed px-4 py-3 transition-colors disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Upload className="text-muted-foreground size-4" />
          <span className="text-[12px] font-medium">
            {uploading ? t("uploading") : t("upload")}
          </span>
        </button>
      </div>

      <div className="border-border-subtle min-w-0 border-t pt-3">
        {staged.length === 0 ? (
          <p className="text-muted-foreground py-2 text-center text-[12px] italic">{t("empty")}</p>
        ) : (
          <ul className="grid gap-2">
            {staged.map((f) => (
              <li
                key={f.id}
                className="border-border-subtle bg-surface-1 grid min-w-0 gap-1.5 rounded-md border px-3 py-2"
              >
                <p className="truncate text-[12px] font-medium">{f.name}</p>
                <div className="text-muted-foreground flex items-center gap-1 font-mono text-[11px]">
                  <span className="w-0 flex-1 truncate">{f.url}</span>
                  <button
                    type="button"
                    onClick={() => copyUrl(f.url)}
                    aria-label={t("copyUrlAriaLabel")}
                    className="hover:text-foreground inline-flex size-6 shrink-0 items-center justify-center rounded transition-colors"
                  >
                    <Copy className="size-3" />
                  </button>
                </div>
                <span className="text-muted-foreground font-mono text-[11px]">
                  {t("bytesLabel", { bytes: f.size_bytes.toLocaleString() })} · {f.mime_type} ·{" "}
                  {t("expires", { date: format.dateTime(new Date(f.expires_at)) })}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
