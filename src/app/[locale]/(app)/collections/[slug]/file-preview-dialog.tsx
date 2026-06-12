"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import {
  DocumentPreviewDialog,
  type DocumentPreviewState,
} from "@/app/[locale]/(app)/_components/document-preview-dialog";
import { getFilePreviewAction } from "@/app/actions/uploaded-files";

type Preview = Awaited<ReturnType<typeof getFilePreviewAction>>;

/**
 * Lazy-loaded markdown preview for an uploaded file. Mounting the dialog
 * doesn't fetch — the effect kicks the request only after `open` flips to
 * true, so file rows don't generate fan-out queries when the panel renders.
 */
export function FilePreviewDialog({
  collectionSlug,
  file,
  open,
  onOpenChange,
}: {
  collectionSlug: string;
  file: { id: string; name: string };
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations("Collections.files.preview");
  const [preview, setPreview] = useState<Preview | null>(null);
  // `loading` is derived: the dialog is open but we don't have a matching
  // preview yet. Avoids calling setState inside the effect body (lint rule).
  const loading = open && (!preview || preview.id !== file.id);

  useEffect(() => {
    if (!open) return;
    if (preview && preview.id === file.id) return;
    let cancelled = false;
    getFilePreviewAction(collectionSlug, file.id)
      .then((p) => {
        if (cancelled) return;
        setPreview(p);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        toast.error(err instanceof Error ? err.message : t("loadFailed"));
        onOpenChange(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, file.id, collectionSlug, preview, onOpenChange, t]);

  const state: DocumentPreviewState =
    loading || !preview
      ? { kind: "loading" }
      : preview.status !== "ready"
        ? {
            kind: "notReady",
            failed: preview.status === "failed",
            statusLabel: preview.status === "failed" ? t("failedTitle") : preview.status,
            error: preview.error,
            description:
              preview.status === "failed" ? t("failedDescription") : t("notReadyDescription"),
          }
        : !preview.extractedMarkdown
          ? { kind: "empty", description: t("noMarkdown") }
          : { kind: "markdown", markdown: preview.extractedMarkdown };

  return (
    <DocumentPreviewDialog
      open={open}
      onOpenChange={onOpenChange}
      title={file.name}
      meta={preview ? <PreviewMeta preview={preview} /> : undefined}
      state={state}
    />
  );
}

function PreviewMeta({ preview }: { preview: Preview }) {
  const t = useTranslations("Collections.files.preview");
  const tBytes = useTranslations("Collections.files.bytes");
  function formatBytes(bytes: number): string {
    if (bytes < 1024) return tBytes("b", { n: bytes });
    if (bytes < 1024 * 1024) return tBytes("kb", { n: (bytes / 1024).toFixed(1) });
    return tBytes("mb", { n: (bytes / (1024 * 1024)).toFixed(1) });
  }
  return (
    <>
      {preview.pageCount !== null ? <span>{t("pages", { count: preview.pageCount })}</span> : null}
      <span>{formatBytes(preview.sizeBytes)}</span>
      <span>{preview.mimeType}</span>
    </>
  );
}
