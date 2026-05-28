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
import { getPageContentAction, type PagePreviewContent } from "@/app/actions/sources";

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

type PreviewLabels = {
  loading: string;
  empty: string;
  catalogHeading: string;
  overviewHeading: string;
  overviewDescription: string;
  overviewContact: string;
  overviewDataController: string;
  overviewRequirements: string;
  overviewSteps: string;
  overviewRelatedLinks: string;
  overviewFlowStart: string;
  overviewMetaDescription: string;
  contactDepartment: string;
  contactEmail: string;
  contactPhone: string;
  dataControllerEmail: string;
};

type Labels = {
  empty: string;
  emptyWithFiles: string;
  fileFilterActive: string;
  clearFileFilter: string;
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
  preview: PreviewLabels;
};

export function IndexedPagesTableClient({
  pages,
  linkedFiles,
  fileCountLabels,
  labels,
  pagination,
  fileFilter,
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
  fileFilter?: { active: boolean; clearHref: string };
}) {
  const [dialogPageUrl, setDialogPageUrl] = useState<string | null>(null);
  const [dialogPageTitle, setDialogPageTitle] = useState<string | null>(null);
  const [previewPage, setPreviewPage] = useState<SerializedPage | null>(null);
  const [previewContent, setPreviewContent] = useState<PagePreviewContent | null>(null);
  const [previewLoading, startPreviewTransition] = useTransition();

  function openPagePreview(p: SerializedPage) {
    setPreviewPage(p);
    setPreviewContent(null);
    startPreviewTransition(async () => {
      const next = await getPageContentAction(p.id);
      setPreviewContent(next);
    });
  }

  const filterBar = fileFilter?.active ? (
    <div className="border-border-subtle bg-surface-2/60 flex items-center justify-between gap-3 rounded-lg border px-3 py-2 text-[12px]">
      <span className="text-muted-foreground">{labels.fileFilterActive}</span>
      <Link
        href={fileFilter.clearHref}
        className="hover:text-brand shrink-0 font-medium transition-colors hover:underline"
      >
        {labels.clearFileFilter}
      </Link>
    </div>
  ) : null;

  if (pages.length === 0) {
    return (
      <div className="grid gap-2">
        {filterBar}
        <div className="border-border-subtle text-muted-foreground rounded-lg border border-dashed px-4 py-8 text-center text-[12px]">
          {fileFilter?.active ? labels.emptyWithFiles : labels.empty}
        </div>
      </div>
    );
  }

  const dialogFiles = dialogPageUrl ? (linkedFiles[dialogPageUrl] ?? []) : [];

  return (
    <>
      {filterBar}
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
        labels={labels.preview}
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
      const next = await getPageContentAction(fileId);
      setContent(next?.rawText ?? null);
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
  labels,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  page: SerializedPage | null;
  content: PagePreviewContent | null;
  loading: boolean;
  labels: PreviewLabels;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[80vh] flex-col overflow-hidden sm:max-w-3xl">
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
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto">
          {loading ? (
            <div className="text-muted-foreground flex items-center gap-2 text-sm">
              <Loader2 className="size-4 animate-spin" />
              {labels.loading}
            </div>
          ) : content ? (
            <>
              <PreviewSection title={labels.catalogHeading}>
                <pre className="text-[12px] leading-relaxed whitespace-pre-wrap">
                  {content.rawText}
                </pre>
              </PreviewSection>
              {content.overview ? (
                <OverviewSections overview={content.overview} labels={labels} />
              ) : null}
            </>
          ) : (
            <p className="text-muted-foreground text-sm italic">{labels.empty}</p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function PreviewSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="bg-muted/20 rounded-md border p-4">
      <h3 className="text-muted-foreground mb-2 text-[11px] font-medium tracking-wide uppercase">
        {title}
      </h3>
      {children}
    </section>
  );
}

function OverviewSections({
  overview,
  labels,
}: {
  overview: NonNullable<PagePreviewContent["overview"]>;
  labels: PreviewLabels;
}) {
  return (
    <PreviewSection title={labels.overviewHeading}>
      <div className="space-y-2">
        {overview.metaDescription ? (
          <CollapsibleField title={labels.overviewMetaDescription} defaultOpen>
            <p className="text-[12px] leading-relaxed">{overview.metaDescription}</p>
          </CollapsibleField>
        ) : null}
        {overview.descriptionText ? (
          <CollapsibleField title={labels.overviewDescription} defaultOpen>
            <pre className="text-[12px] leading-relaxed whitespace-pre-wrap">
              {overview.descriptionText}
            </pre>
          </CollapsibleField>
        ) : null}
        {overview.contact ? (
          <CollapsibleField title={labels.overviewContact} defaultOpen>
            <dl className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1 text-[12px]">
              {overview.contact.department ? (
                <>
                  <dt className="text-muted-foreground">{labels.contactDepartment}</dt>
                  <dd>{overview.contact.department}</dd>
                </>
              ) : null}
              {overview.contact.email ? (
                <>
                  <dt className="text-muted-foreground">{labels.contactEmail}</dt>
                  <dd className="font-mono">{overview.contact.email}</dd>
                </>
              ) : null}
              {overview.contact.phone ? (
                <>
                  <dt className="text-muted-foreground">{labels.contactPhone}</dt>
                  <dd className="font-mono">{overview.contact.phone}</dd>
                </>
              ) : null}
            </dl>
          </CollapsibleField>
        ) : null}
        {overview.steps.length > 0 ? (
          <CollapsibleField title={`${labels.overviewSteps} (${overview.steps.length})`}>
            <ol className="list-inside list-decimal space-y-1 text-[12px]">
              {overview.steps.map((step, i) => (
                <li key={`${i}-${step}`}>{step}</li>
              ))}
            </ol>
          </CollapsibleField>
        ) : null}
        {overview.requirements.length > 0 ? (
          <CollapsibleField
            title={`${labels.overviewRequirements} (${overview.requirements.length})`}
          >
            <ul className="list-inside list-disc space-y-1 text-[12px]">
              {overview.requirements.map((req, i) => (
                <li key={`${i}-${req}`}>{req}</li>
              ))}
            </ul>
          </CollapsibleField>
        ) : null}
        {overview.relatedLinks.length > 0 ? (
          <CollapsibleField
            title={`${labels.overviewRelatedLinks} (${overview.relatedLinks.length})`}
          >
            <ul className="space-y-1 text-[12px]">
              {overview.relatedLinks.map((link, i) => (
                <li key={`${i}-${link.href}`}>
                  <a
                    href={link.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-foreground hover:underline"
                  >
                    {link.text}
                  </a>
                  <span className="text-muted-foreground ml-2 font-mono text-[11px]">
                    {link.href}
                  </span>
                </li>
              ))}
            </ul>
          </CollapsibleField>
        ) : null}
        {overview.dataController ? (
          <CollapsibleField
            title={`${labels.overviewDataController} (${overview.dataController.sections.length})`}
          >
            <div className="space-y-2 text-[12px]">
              {overview.dataController.email ? (
                <p>
                  <span className="text-muted-foreground">{labels.dataControllerEmail}:</span>{" "}
                  <span className="font-mono">{overview.dataController.email}</span>
                </p>
              ) : null}
              {overview.dataController.sections.map((section, i) => (
                <div key={`${i}-${section.heading}`}>
                  <h4 className="font-medium">{section.heading}</h4>
                  <ul className="ml-4 list-outside list-disc space-y-0.5">
                    {section.items.map((item, j) => (
                      <li key={`${j}-${item}`}>{item}</li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </CollapsibleField>
        ) : null}
        {overview.flowStartUrl ? (
          <p className="text-muted-foreground pt-1 text-[11px]">
            {labels.overviewFlowStart}: <span className="font-mono">{overview.flowStartUrl}</span>
          </p>
        ) : null}
      </div>
    </PreviewSection>
  );
}

function CollapsibleField({
  title,
  defaultOpen = false,
  children,
}: {
  title: string;
  defaultOpen?: boolean;
  children: React.ReactNode;
}) {
  return (
    <details className="group bg-card rounded-md border" open={defaultOpen}>
      <summary className="text-foreground hover:bg-muted/40 cursor-pointer list-none px-3 py-2 text-[12px] font-medium select-none">
        <span className="text-muted-foreground mr-2 inline-block transition-transform group-open:rotate-90">
          ▸
        </span>
        {title}
      </summary>
      <div className="px-3 pt-1 pb-3">{children}</div>
    </details>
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
