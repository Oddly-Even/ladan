"use client";

import { useState, useTransition } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Eye,
  ExternalLink,
  FileText,
  Loader2,
  MoreHorizontal,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { Link } from "@/i18n/navigation";
import { getPageContentAction } from "@/app/actions/sources";

export type SerializedLinkedFile = {
  id: string;
  url: string;
  title: string | null;
  mimeType: string;
  fetchedAt: string;
  fetchedAtFormatted?: string;
};

type SerializedPage = {
  id: string;
  url: string;
  title: string | null;
  status: string | null;
  fetchedAt: string;
};

type Labels = {
  empty: string;
  columnTitle: string;
  columnUrl: string;
  columnFetched: string;
  columnFiles: string;
  noTitle: string;
  showingRange: string;
  paginationLabel: string;
  previous: string;
  next: string;
  previousPage: string;
  nextPage: string;
  viewContent: string;
  statusLabels: Record<string, string>;
};

export function IndexedPagesTableClient({
  pages,
  linkedFiles,
  fileCountLabels,
  labels,
  pagination,
}: {
  pages: SerializedPage[];
  linkedFiles: Record<string, (SerializedLinkedFile & { fetchedAtFormatted: string })[]>;
  fileCountLabels: Record<string, string>;
  labels: Labels;
  pagination: {
    hasPrev: boolean;
    hasNext: boolean;
    prevHref: string;
    nextHref: string;
  };
}) {
  const [dialogPageUrl, setDialogPageUrl] = useState<string | null>(null);
  const [dialogPageTitle, setDialogPageTitle] = useState<string | null>(null);
  const [previewPage, setPreviewPage] = useState<SerializedPage | null>(null);
  const [previewContent, setPreviewContent] = useState<string | null>(null);
  const [previewLoading, startPreviewTransition] = useTransition();

  function openPagePreview(p: SerializedPage) {
    setPreviewPage(p);
    setPreviewContent(null);
    startPreviewTransition(async () => {
      const text = await getPageContentAction(p.id);
      setPreviewContent(text);
    });
  }

  if (pages.length === 0) {
    return (
      <div className="border-border-subtle text-muted-foreground rounded-lg border border-dashed px-4 py-8 text-center text-[12px]">
        {labels.empty}
      </div>
    );
  }

  const dialogFiles = dialogPageUrl ? (linkedFiles[dialogPageUrl] ?? []) : [];

  return (
    <>
      <div className="border-border-subtle bg-card ring-foreground/5 overflow-hidden rounded-lg border ring-1">
        <Table className="table-fixed">
          <colgroup>
            <col className="w-8" />
            <col className="w-[35%]" />
            <col className="w-[35%]" />
            <col />
            <col className="w-16" />
            <col className="w-12" />
          </colgroup>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="pr-0 pl-4" />
              <TableHead className="text-muted-foreground text-[11px] font-normal tracking-wide uppercase">
                {labels.columnTitle}
              </TableHead>
              <TableHead className="text-muted-foreground text-[11px] font-normal tracking-wide uppercase">
                {labels.columnUrl}
              </TableHead>
              <TableHead className="text-muted-foreground text-right text-[11px] font-normal tracking-wide uppercase">
                {labels.columnFetched}
              </TableHead>
              <TableHead className="text-muted-foreground text-right text-[11px] font-normal tracking-wide uppercase">
                {labels.columnFiles}
              </TableHead>
              <TableHead className="pr-4" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {pages.map((p) => {
              const files = linkedFiles[p.url] ?? [];
              const fileCount = fileCountLabels[p.url];
              return (
                <TableRow key={p.id} className="hover:bg-surface-2">
                  <TableCell className="overflow-hidden pr-0 pl-4">
                    <StatusDot status={p.status} labels={labels.statusLabels} />
                  </TableCell>
                  <TableCell className="overflow-hidden">
                    <button
                      type="button"
                      onClick={() => openPagePreview(p)}
                      className="hover:text-brand block w-full cursor-pointer truncate text-left font-medium tracking-[-0.005em] transition-colors"
                    >
                      {p.title ?? (
                        <span className="text-muted-foreground italic">{labels.noTitle}</span>
                      )}
                    </button>
                  </TableCell>
                  <TableCell className="overflow-hidden">
                    <a
                      href={p.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-muted-foreground hover:text-brand flex items-center gap-1 font-mono text-[12px] transition-colors"
                      title={p.url}
                    >
                      <span className="truncate">{p.url}</span>
                      <ExternalLink className="size-3 shrink-0" aria-hidden />
                    </a>
                  </TableCell>
                  <TableCell className="text-muted-foreground text-right font-mono text-[11px]">
                    {p.fetchedAt}
                  </TableCell>
                  <TableCell className="text-right">
                    {files.length > 0 ? (
                      <Badge
                        variant="secondary"
                        className="cursor-pointer text-[10px]"
                        onClick={() => {
                          setDialogPageUrl(p.url);
                          setDialogPageTitle(p.title);
                        }}
                      >
                        {files.length}
                      </Badge>
                    ) : (
                      <span className="text-muted-foreground text-[11px]">0</span>
                    )}
                  </TableCell>
                  <TableCell className="pr-4">
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={
                          <Button variant="ghost" size="icon-sm" className="cursor-pointer">
                            <MoreHorizontal />
                          </Button>
                        }
                      />
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onClick={() => openPagePreview(p)}>
                          <Eye />
                          {labels.viewContent}
                        </DropdownMenuItem>
                        {fileCount ? (
                          <DropdownMenuItem
                            onClick={() => {
                              setDialogPageUrl(p.url);
                              setDialogPageTitle(p.title);
                            }}
                          >
                            <FileText />
                            {fileCount}
                          </DropdownMenuItem>
                        ) : null}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
        <div className="border-border-subtle text-muted-foreground flex items-center justify-between gap-3 border-t px-4 py-2 text-[11px]">
          <span>{labels.showingRange}</span>
          <nav aria-label={labels.paginationLabel} className="flex items-center gap-1">
            <PaginationButton
              disabled={!pagination.hasPrev}
              href={pagination.prevHref}
              ariaLabel={labels.previousPage}
            >
              <ChevronLeft className="size-3.5" />
              <span className="hidden sm:inline">{labels.previous}</span>
            </PaginationButton>
            <PaginationButton
              disabled={!pagination.hasNext}
              href={pagination.nextHref}
              ariaLabel={labels.nextPage}
            >
              <span className="hidden sm:inline">{labels.next}</span>
              <ChevronRight className="size-3.5" />
            </PaginationButton>
          </nav>
        </div>
      </div>

      <LinkedFilesDialog
        open={!!dialogPageUrl}
        onOpenChange={(open) => {
          if (!open) setDialogPageUrl(null);
        }}
        pageTitle={dialogPageTitle}
        pageUrl={dialogPageUrl}
        files={dialogFiles}
      />

      <PagePreviewDialog
        open={!!previewPage}
        onOpenChange={(open) => {
          if (!open) {
            setPreviewPage(null);
            setPreviewContent(null);
          }
        }}
        page={previewPage}
        content={previewContent}
        loading={previewLoading}
      />
    </>
  );
}

function LinkedFilesDialog({
  open,
  onOpenChange,
  pageTitle,
  pageUrl,
  files,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pageTitle: string | null;
  pageUrl: string | null;
  files: (SerializedLinkedFile & { fetchedAtFormatted: string })[];
}) {
  const [selectedFileId, setSelectedFileId] = useState<string | null>(null);
  const [content, setContent] = useState<string | null>(null);
  const [loading, startTransition] = useTransition();

  function selectFile(fileId: string) {
    if (fileId === selectedFileId) return;
    setSelectedFileId(fileId);
    setContent(null);
    startTransition(async () => {
      const text = await getPageContentAction(fileId);
      setContent(text);
    });
  }

  function handleOpenChange(next: boolean) {
    if (!next) {
      setSelectedFileId(null);
      setContent(null);
    }
    onOpenChange(next);
  }

  const selectedFile = files.find((f) => f.id === selectedFileId);

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="flex max-h-[70vh] flex-col overflow-hidden sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle className="truncate text-sm">
            {pageTitle ? `Filer från sidan: ${pageTitle}` : "Länkade filer"}
          </DialogTitle>
          {pageUrl ? (
            <a
              href={pageUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 truncate font-mono text-[11px] transition-colors"
            >
              {pageUrl}
              <ExternalLink className="size-3 shrink-0" />
            </a>
          ) : null}
        </DialogHeader>

        <div className="flex min-h-0 flex-1 gap-3 overflow-hidden">
          {/* File list */}
          <div className="w-60 shrink-0 overflow-y-auto rounded-md border">
            {files.map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => selectFile(f.id)}
                className={cn(
                  "flex min-w-0 items-center gap-2 border-b px-3 py-2 text-left transition-colors last:border-b-0",
                  selectedFileId === f.id ? "bg-surface-2" : "hover:bg-surface-2/50",
                )}
              >
                <FileText className="text-muted-foreground size-3.5 shrink-0" aria-hidden />
                <span className="min-w-0 flex-1 text-[12px] leading-snug">
                  {f.title ?? filenameFromUrl(f.url)}
                </span>
              </button>
            ))}
          </div>

          {/* Preview pane */}
          <div className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-md border">
            {selectedFile ? (
              <>
                <div className="border-b px-4 py-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="min-w-0 truncate text-[12px] font-medium">
                      {selectedFile.title ?? filenameFromUrl(selectedFile.url)}
                    </span>
                    <a
                      href={selectedFile.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-muted-foreground hover:text-foreground ml-auto shrink-0 transition-colors"
                      title="Öppna original"
                    >
                      <ExternalLink className="size-3.5" />
                    </a>
                  </div>
                </div>
                <div className="bg-muted/20 flex-1 overflow-y-auto p-4">
                  {loading ? (
                    <div className="text-muted-foreground flex items-center gap-2 text-sm">
                      <Loader2 className="size-4 animate-spin" />
                      Laddar innehåll…
                    </div>
                  ) : content ? (
                    <pre className="text-[12px] leading-relaxed whitespace-pre-wrap">{content}</pre>
                  ) : (
                    <p className="text-muted-foreground text-sm italic">
                      Inget innehåll extraherat.
                    </p>
                  )}
                </div>
              </>
            ) : (
              <div className="text-muted-foreground flex flex-1 items-center justify-center text-sm">
                Välj en fil för att förhandsgranska
              </div>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function PagePreviewDialog({
  open,
  onOpenChange,
  page: p,
  content,
  loading,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  page: SerializedPage | null;
  content: string | null;
  loading: boolean;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[70vh] flex-col overflow-hidden sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle className="truncate text-sm">{p?.title ?? p?.url ?? ""}</DialogTitle>
          {p?.url ? (
            <a
              href={p.url}
              target="_blank"
              rel="noopener noreferrer"
              className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 truncate font-mono text-[11px] transition-colors"
            >
              {p.url}
              <ExternalLink className="size-3 shrink-0" />
            </a>
          ) : null}
        </DialogHeader>
        <div className="bg-muted/20 min-h-0 flex-1 overflow-y-auto rounded-md border p-4">
          {loading ? (
            <div className="text-muted-foreground flex items-center gap-2 text-sm">
              <Loader2 className="size-4 animate-spin" />
              Laddar innehåll…
            </div>
          ) : content ? (
            <pre className="text-[12px] leading-relaxed whitespace-pre-wrap">{content}</pre>
          ) : (
            <p className="text-muted-foreground text-sm italic">Inget innehåll extraherat.</p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function PaginationButton({
  disabled,
  href,
  ariaLabel,
  children,
}: {
  disabled: boolean;
  href: string;
  ariaLabel: string;
  children: React.ReactNode;
}) {
  const className = cn(
    "border-border-subtle bg-surface-1 inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] transition-colors duration-150 ease-[var(--ease-out-quart)]",
    disabled
      ? "text-muted-foreground/60 pointer-events-none opacity-60"
      : "text-muted-foreground hover:bg-surface-2 hover:text-foreground",
  );
  if (disabled) {
    return (
      <span aria-disabled className={className}>
        {children}
      </span>
    );
  }
  return (
    <Link href={href} aria-label={ariaLabel} className={className}>
      {children}
    </Link>
  );
}

function StatusDot({ status, labels }: { status: string | null; labels: Record<string, string> }) {
  const dotClass =
    status === "indexed" || status === "unchanged"
      ? "bg-success"
      : status
        ? "bg-destructive"
        : "bg-muted-foreground/20";
  const label = (status && labels[status]) || labels["unknown"] || "";

  return (
    <Tooltip>
      <TooltipTrigger render={<span />} className={cn("block size-2 rounded-full", dotClass)} />
      <TooltipContent side="top">{label}</TooltipContent>
    </Tooltip>
  );
}

function filenameFromUrl(url: string): string {
  try {
    const last = new URL(url).pathname.split("/").filter(Boolean).pop();
    return last ? decodeURIComponent(last) : url;
  } catch {
    return url;
  }
}
