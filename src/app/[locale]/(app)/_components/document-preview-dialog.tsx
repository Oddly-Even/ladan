"use client";

import { Download, ExternalLink } from "lucide-react";
import { useTranslations } from "next-intl";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Markdown } from "@/components/ui/markdown";
import { Skeleton } from "@/components/ui/skeleton";

/**
 * Where the download button gets its bytes:
 * - `href`: a same-origin streaming route (original uploaded bytes) — the
 *   `download` attribute forces save-as even when the route serves `inline`.
 * - `text`: in-memory extracted content (push documents, crawled pages) turned
 *   into a Blob on click. Useful for grabbing what was ingested, e.g. to
 *   re-push it.
 */
export type DocumentPreviewDownload =
  | { href: string; filename: string }
  | { text: string; filename: string; mimeType?: string };

function sanitizeFilename(name: string): string {
  return name.replace(/[^\w.\- ]/g, "_");
}

function triggerBlobDownload(text: string, filename: string, mimeType: string) {
  const url = URL.createObjectURL(new Blob([text], { type: mimeType }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * What the preview body should render. Exactly one state at a time:
 *
 * - `loading`  — content fetch in flight (skeleton)
 * - `notReady` — the document hasn't produced viewable content (pending /
 *   indexing / failed); `failed` flips the badge to destructive and surfaces
 *   `error`
 * - `empty`    — fetch finished but there is no extracted content
 * - `markdown` — extracted content, rendered with the shared `<Markdown>`
 *
 * Callers can override the generic state descriptions (e.g. the uploaded-files
 * panel hints at its re-ingest menu on failure).
 */
export type DocumentPreviewState =
  | { kind: "loading" }
  | {
      kind: "notReady";
      failed: boolean;
      /** Translated status label shown as the badge text. */
      statusLabel: string;
      error?: string | null;
      description?: string;
    }
  | { kind: "empty"; description?: string }
  | { kind: "markdown"; markdown: string };

/**
 * Shared body for "what did we ingest?" previews. The markdown the LLM sees is
 * exactly what renders here, so every surface that embeds this doubles as an
 * extraction-quality debugging tool. Use `DocumentPreviewDialog` for the
 * standard dialog shell; embed the body directly inside custom layouts (e.g.
 * the linked-files master–detail pane).
 */
export function DocumentPreviewBody({
  state,
  before,
  extra,
}: {
  state: DocumentPreviewState;
  /** Optional block rendered above the content (e.g. a personal-data notice). */
  before?: React.ReactNode;
  /** Optional sections appended below the content (e.g. e-service overview). */
  extra?: React.ReactNode;
}) {
  const t = useTranslations("DocumentPreview");

  if (state.kind === "loading") {
    return (
      <div className="grid gap-2 py-4">
        <Skeleton className="h-4 w-1/3" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-2/3" />
        <Skeleton className="mt-4 h-4 w-1/4" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-3/4" />
      </div>
    );
  }

  if (state.kind === "notReady") {
    return (
      <div className="grid gap-2 py-6">
        <Badge variant={state.failed ? "destructive" : "soft"} className="w-fit">
          {state.statusLabel}
        </Badge>
        {state.error ? <p className="text-destructive text-sm">{state.error}</p> : null}
        <p className="text-muted-foreground text-sm">
          {state.description ?? (state.failed ? t("failedDescription") : t("notReadyDescription"))}
        </p>
      </div>
    );
  }

  if (state.kind === "empty") {
    return (
      <p className="text-muted-foreground py-8 text-center text-sm">
        {state.description ?? t("empty")}
      </p>
    );
  }

  return (
    <div className="space-y-4 py-2">
      {before}
      <Markdown>{state.markdown}</Markdown>
      {extra}
    </div>
  );
}

/**
 * Standard dialog shell around `DocumentPreviewBody`: truncated title, an
 * optional external link to the original, an optional meta row (status badge,
 * size, folder path, …) and a scrollable body.
 */
export function DocumentPreviewDialog({
  open,
  onOpenChange,
  title,
  originalUrl,
  download,
  meta,
  state,
  before,
  extra,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  /** Link to the source document/page, opened in a new tab. */
  originalUrl?: string | null;
  /** Lets the operator save the original bytes / extracted content locally. */
  download?: DocumentPreviewDownload | null;
  /** Chips/text rendered under the title (already translated by the caller). */
  meta?: React.ReactNode;
  state: DocumentPreviewState;
  /** Block rendered above the content (e.g. a personal-data notice). */
  before?: React.ReactNode;
  extra?: React.ReactNode;
}) {
  const t = useTranslations("DocumentPreview");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle className="truncate">{title}</DialogTitle>
          {originalUrl || download ? (
            <div className="flex items-center gap-3">
              {originalUrl ? (
                <a
                  href={originalUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-muted-foreground hover:text-foreground inline-flex min-w-0 items-center gap-1 truncate font-mono text-[11px] transition-colors"
                >
                  <span className="truncate">{originalUrl}</span>
                  <ExternalLink className="size-3 shrink-0" aria-hidden />
                </a>
              ) : null}
              {download ? (
                "href" in download ? (
                  <Button
                    variant="outline"
                    size="sm"
                    className="ml-auto h-6 shrink-0 gap-1.5 text-[11px]"
                    nativeButton={false}
                    render={
                      <a href={download.href} download={sanitizeFilename(download.filename)} />
                    }
                  >
                    <Download className="size-3" aria-hidden />
                    {t("download")}
                  </Button>
                ) : (
                  <Button
                    variant="outline"
                    size="sm"
                    className="ml-auto h-6 shrink-0 gap-1.5 text-[11px]"
                    onClick={() =>
                      triggerBlobDownload(
                        download.text,
                        sanitizeFilename(download.filename),
                        download.mimeType ?? "text/markdown",
                      )
                    }
                  >
                    <Download className="size-3" aria-hidden />
                    {t("download")}
                  </Button>
                )
              ) : null}
            </div>
          ) : null}
          {meta ? (
            <DialogDescription className="flex flex-wrap items-center gap-2 font-mono text-xs">
              {meta}
            </DialogDescription>
          ) : null}
        </DialogHeader>

        <div className="-mx-6 flex-1 overflow-y-auto px-6">
          <DocumentPreviewBody state={state} before={before} extra={extra} />
        </div>
      </DialogContent>
    </Dialog>
  );
}
