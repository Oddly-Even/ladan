"use client";

import { useCallback } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { uploadFileAction } from "@/app/actions/uploaded-files";

/**
 * Accepted upload types. The browser's MIME hint can be empty (notably for
 * `.md`), so callers also map by extension via {@link guessMimeFromName}.
 * Tabular files (CSV/XLSX) are ingested as queryable datasets, not chunked.
 */
export const ACCEPTED_MIME_TYPES = [
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "text/markdown",
  "text/plain",
  "text/csv",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
];

export const ACCEPTED_EXTENSIONS = ".pdf,.docx,.md,.txt,.csv,.xlsx";

export function guessMimeFromName(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith(".pdf")) return "application/pdf";
  if (lower.endsWith(".docx"))
    return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  if (lower.endsWith(".md")) return "text/markdown";
  if (lower.endsWith(".txt")) return "text/plain";
  if (lower.endsWith(".csv")) return "text/csv";
  if (lower.endsWith(".xlsx"))
    return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  return "";
}

/** Effective mime for a file, falling back to its extension. */
export function effectiveMime(file: File): string {
  return file.type || guessMimeFromName(file.name);
}

export function isAcceptedFile(file: File): boolean {
  return ACCEPTED_MIME_TYPES.includes(effectiveMime(file));
}

/**
 * Sequential file-upload primitive shared by the add-source file step, the
 * source-list drag shortcut, and the focused file view. Validates by mime,
 * uploads each accepted file with its own multipart POST (no thundering herd),
 * and tracks the batch with a single progress toast. Returns the number of
 * files that were accepted + queued so callers can advance their own UI (jump
 * to page 1, close the dialog, refresh the list).
 */
export function useFileUpload(collectionSlug: string) {
  const tUpload = useTranslations("Collections.files.upload");

  const uploadFiles = useCallback(
    async (picked: File[]): Promise<{ accepted: number; failed: number }> => {
      const accepted = picked.filter((file) => {
        if (isAcceptedFile(file)) return true;
        toast.error(
          tUpload("unsupportedType", {
            mime: effectiveMime(file) || tUpload("unsupportedTypeUnknown"),
          }),
        );
        return false;
      });
      if (accepted.length === 0) return { accepted: 0, failed: 0 };

      const total = accepted.length;
      const toastId = `upload-${collectionSlug}-${accepted[0]?.name ?? "batch"}`;
      let done = 0;
      let failed = 0;
      let lastError: string | undefined;
      toast.loading(tUpload("uploadingProgress", { done, total }), { id: toastId });

      for (const file of accepted) {
        try {
          const form = new FormData();
          form.append("file", file);
          await uploadFileAction(collectionSlug, form);
        } catch (err) {
          failed += 1;
          if (err instanceof Error) lastError = err.message;
        } finally {
          done += 1;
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
      return { accepted: total, failed };
    },
    [collectionSlug, tUpload],
  );

  return { uploadFiles, accept: ACCEPTED_EXTENSIONS } as const;
}
