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
        : preview.tabularMetadata
          ? { kind: "markdown", markdown: datasetMarkdown(preview.tabularMetadata, t) }
          : !preview.extractedMarkdown
            ? { kind: "empty", description: t("noMarkdown") }
            : { kind: "markdown", markdown: preview.extractedMarkdown };

  return (
    <DocumentPreviewDialog
      open={open}
      onOpenChange={onOpenChange}
      title={file.name}
      download={{
        href: `/api/collections/${collectionSlug}/files/${file.id}/download`,
        filename: file.name,
      }}
      meta={preview ? <PreviewMeta preview={preview} /> : undefined}
      state={state}
    />
  );
}

/** Escape a sample-row cell so it can't break out of the GFM table. */
function mdCell(value: unknown): string {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .replace(/\|/g, "\\|")
    .trim();
}

/**
 * Tabular files carry no extracted markdown — the ingested artifact is the
 * DuckDB-queryable sheet. Render its stored summary (schema + the sample rows
 * captured at ingest) as markdown so the preview still answers "what did we
 * ingest?".
 */
function datasetMarkdown(
  meta: NonNullable<NonNullable<Preview>["tabularMetadata"]>,
  t: ReturnType<typeof useTranslations>,
): string {
  const parts: string[] = [];
  for (const sheet of meta.sheets) {
    if (meta.sheets.length > 1) parts.push(`## ${sheet.name}`);
    parts.push(t("dataset.shape", { rows: sheet.rowCount, columns: sheet.columns.length }));
    if (sheet.rejectedRows) parts.push(t("dataset.rejectedRows", { count: sheet.rejectedRows }));

    parts.push(
      [
        `| ${t("dataset.column")} | ${t("dataset.type")} |`,
        "| --- | --- |",
        ...sheet.columns.map((c) => `| ${mdCell(c.name)} | \`${mdCell(c.type)}\` |`),
      ].join("\n"),
    );

    if (sheet.sampleRows.length > 0) {
      const names = sheet.columns.map((c) => c.name);
      parts.push(`### ${t("dataset.sampleHeading")}`);
      parts.push(
        [
          `| ${names.map(mdCell).join(" | ")} |`,
          `| ${names.map(() => "---").join(" | ")} |`,
          ...sheet.sampleRows.map((row) => `| ${names.map((n) => mdCell(row[n])).join(" | ")} |`),
        ].join("\n"),
      );
    }
  }
  return parts.join("\n\n");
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
