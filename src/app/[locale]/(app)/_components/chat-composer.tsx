"use client";

/**
 * Shared chat composer — attach button, multiline textarea (Enter sends,
 * Shift+Enter newline), send button, and staged-file attachments. Used by the
 * MCP-server playground and the completion-endpoint preview so both get the
 * same input, file upload, and focus behaviour.
 *
 * Files are staged via the generic `/api/uploads` tier (`uploadToStagingAction`)
 * and handed to the model as URLs in the request body, so IT ingests them with
 * the server's own tool — we never ingest server-side.
 */
import type * as React from "react";
import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Loader2, Paperclip, Send, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { uploadToStagingAction } from "@/app/actions/tool-playground";
import type { StagedUploadPublic } from "@/lib/files/staged-files";

export type ComposerAttachment = { name: string; url: string };

export function ChatComposer({
  busy,
  disabled = false,
  placeholder,
  enableAttach = true,
  apiKeyId,
  onSend,
  onStaged,
}: {
  /** A turn is streaming — disables input + shows the send spinner. */
  busy: boolean;
  /** Extra send gate (e.g. no model/session selected yet). */
  disabled?: boolean;
  placeholder?: string;
  enableAttach?: boolean;
  /** When set, files stage under this Access grant's scope (grant playground). */
  apiKeyId?: string;
  onSend: (text: string, attachments: ComposerAttachment[]) => void;
  /** Notified as each file finishes staging (e.g. to refresh a files panel). */
  onStaged?: (files: StagedUploadPublic[]) => void;
}) {
  const t = useTranslations("McpServers.chat");
  const [input, setInput] = useState("");
  const [attachments, setAttachments] = useState<StagedUploadPublic[]>([]);
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const canSend =
    (input.trim().length > 0 || attachments.length > 0) && !busy && !uploading && !disabled;

  async function onFilesSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    if (fileInputRef.current) fileInputRef.current.value = "";
    if (files.length === 0 || uploading) return;
    setUploading(true);
    try {
      for (const file of files) {
        const fd = new FormData();
        fd.set("file", file);
        const staged = await uploadToStagingAction(fd, apiKeyId);
        setAttachments((prev) => [...prev, staged]);
        onStaged?.([staged]);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("attachFailed"));
    } finally {
      setUploading(false);
    }
  }

  function submit() {
    if (!canSend) return;
    const typed = input.trim();
    const names = attachments.map((a) => a.name);
    // Visible bubble shows the typed text + a compact 📎 filename line; the
    // actionable URLs ride in the request body.
    const text = [typed, names.length ? `📎 ${names.join(", ")}` : ""].filter(Boolean).join("\n\n");
    const sent = attachments.map((a) => ({ name: a.name, url: a.url }));
    setInput("");
    setAttachments([]);
    onSend(text, sent);
    textareaRef.current?.focus();
  }

  return (
    <>
      {attachments.length > 0 || uploading ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {attachments.map((a) => (
            <span
              key={a.id}
              className="border-border-subtle bg-surface-1 inline-flex max-w-[14rem] items-center gap-1.5 rounded-md border py-0.5 pr-1 pl-2 text-[12px]"
            >
              <Paperclip className="text-muted-foreground size-3 shrink-0" />
              <span className="truncate font-medium">{a.name}</span>
              <button
                type="button"
                onClick={() => setAttachments((prev) => prev.filter((x) => x.id !== a.id))}
                aria-label={t("removeAttachment")}
                className="hover:text-foreground text-muted-foreground inline-flex size-4 shrink-0 items-center justify-center rounded"
              >
                <X className="size-3" />
              </button>
            </span>
          ))}
          {uploading ? (
            <span className="text-muted-foreground inline-flex items-center gap-1.5 text-[12px]">
              <Loader2 className="size-3 animate-spin" />
              {t("attaching")}
            </span>
          ) : null}
        </div>
      ) : null}

      {enableAttach ? (
        <input
          type="file"
          multiple
          ref={fileInputRef}
          className="sr-only"
          onChange={onFilesSelected}
          disabled={uploading}
        />
      ) : null}
      <div className="flex items-end gap-2">
        {enableAttach ? (
          <Button
            size="icon"
            variant="outline"
            onClick={() => fileInputRef.current?.click()}
            disabled={uploading || busy}
            aria-label={t("attach")}
            title={t("attach")}
          >
            <Paperclip />
          </Button>
        ) : null}
        <Textarea
          ref={textareaRef}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
          placeholder={placeholder ?? t("inputPlaceholder")}
          rows={2}
          className="min-h-0 resize-none"
        />
        <Button size="icon" onClick={submit} disabled={!canSend} aria-label={t("send")}>
          {busy ? <Loader2 className="animate-spin" /> : <Send />}
        </Button>
      </div>
    </>
  );
}
