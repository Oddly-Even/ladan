"use client";

import { useEffect, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { getFilePreviewAction } from "@/app/actions/uploaded-files";

type Preview = Awaited<ReturnType<typeof getFilePreviewAction>>;

/**
 * Lazy-loaded markdown preview for an uploaded file. Mounting the dialog
 * doesn't fetch — the effect kicks the request only after `open` flips to
 * true, so file rows don't generate fan-out queries when the panel renders.
 *
 * Rendered with `react-markdown` + `remark-gfm` (tables, strikethrough,
 * task lists) using inline component overrides — no `@tailwindcss/typography`
 * plugin needed for this scope. The markdown the LLM sees is exactly what
 * we render here, which makes the dialog double as an extraction-quality
 * debugging tool: if a table comes back as garbled text in `search_knowledge`
 * results, the operator can open the preview and confirm where it broke.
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

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle className="truncate">{file.name}</DialogTitle>
          <DialogDescription className="flex flex-wrap items-center gap-2 font-mono text-xs">
            {preview ? <PreviewMeta preview={preview} /> : null}
          </DialogDescription>
        </DialogHeader>

        <div className="-mx-6 flex-1 overflow-y-auto px-6">
          {loading || !preview ? (
            <div className="grid gap-2 py-4">
              <Skeleton className="h-4 w-1/3" />
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="mt-4 h-4 w-1/4" />
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-3/4" />
            </div>
          ) : preview.status !== "ready" ? (
            <NotReadyState status={preview.status} error={preview.error} />
          ) : !preview.extractedMarkdown ? (
            <p className="text-muted-foreground py-8 text-center text-sm">{t("noMarkdown")}</p>
          ) : (
            <MarkdownBody markdown={preview.extractedMarkdown} />
          )}
        </div>
      </DialogContent>
    </Dialog>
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

function NotReadyState({ status, error }: { status: Preview["status"]; error: string | null }) {
  const t = useTranslations("Collections.files.preview");
  if (status === "failed") {
    return (
      <div className="grid gap-2 py-6">
        <Badge variant="destructive" className="w-fit">
          {t("failedTitle")}
        </Badge>
        {error ? <p className="text-destructive text-sm">{error}</p> : null}
        <p className="text-muted-foreground text-sm">{t("failedDescription")}</p>
      </div>
    );
  }
  return (
    <div className="grid gap-2 py-6">
      <Badge variant="soft" className="w-fit">
        {status}
      </Badge>
      <p className="text-muted-foreground text-sm">{t("notReadyDescription")}</p>
    </div>
  );
}

function MarkdownBody({ markdown }: { markdown: string }) {
  return (
    <div className="text-foreground py-2 text-sm leading-relaxed">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          h1: (props) => (
            <h1 className="mt-6 mb-2 text-xl font-semibold tracking-[-0.01em]" {...props} />
          ),
          h2: (props) => (
            <h2 className="mt-6 mb-2 text-lg font-semibold tracking-[-0.01em]" {...props} />
          ),
          h3: (props) => <h3 className="mt-4 mb-1 text-base font-semibold" {...props} />,
          h4: (props) => <h4 className="mt-3 mb-1 text-sm font-semibold" {...props} />,
          p: (props) => <p className="my-2 whitespace-pre-wrap" {...props} />,
          ul: (props) => <ul className="my-2 ml-5 list-disc space-y-1" {...props} />,
          ol: (props) => <ol className="my-2 ml-5 list-decimal space-y-1" {...props} />,
          li: (props) => <li className="leading-relaxed" {...props} />,
          a: (props) => (
            <a
              className="text-brand underline-offset-2 hover:underline"
              target="_blank"
              rel="noreferrer"
              {...props}
            />
          ),
          code: ({ className, children, ...props }) => {
            const isBlock = className?.startsWith("language-");
            if (isBlock) {
              return (
                <code className="font-mono text-xs" {...props}>
                  {children}
                </code>
              );
            }
            return (
              <code className="bg-muted rounded px-1 py-0.5 font-mono text-xs" {...props}>
                {children}
              </code>
            );
          },
          pre: (props) => (
            <pre
              className="bg-muted/60 my-3 overflow-x-auto rounded-md p-3 font-mono text-xs"
              {...props}
            />
          ),
          blockquote: (props) => (
            <blockquote
              className="border-border text-muted-foreground my-3 border-l-2 pl-3 italic"
              {...props}
            />
          ),
          table: (props) => (
            <div className="my-3 overflow-x-auto">
              <table className="border-border w-full border-collapse border text-xs" {...props} />
            </div>
          ),
          th: (props) => (
            <th
              className="border-border bg-muted/50 border px-2 py-1 text-left font-semibold"
              {...props}
            />
          ),
          td: (props) => <td className="border-border border px-2 py-1 align-top" {...props} />,
          hr: () => <hr className="border-border my-4" />,
        }}
      >
        {markdown}
      </ReactMarkdown>
    </div>
  );
}
