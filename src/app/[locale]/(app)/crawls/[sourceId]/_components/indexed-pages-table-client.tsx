"use client";

import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import {
  ChevronLeft,
  ChevronRight,
  Eye,
  ExternalLink,
  FileText,
  MoreHorizontal,
  ShieldAlert,
  Trash2,
} from "lucide-react";
import type { ColumnDef } from "@tanstack/react-table";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DataTable } from "@/components/ui/data-table";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ConfirmDialog } from "@/components/ui/form-dialog";
import { Label } from "@/components/ui/label";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { Link, useRouter } from "@/i18n/navigation";
import {
  DocumentPreviewBody,
  DocumentPreviewDialog,
  type DocumentPreviewState,
} from "@/app/[locale]/(app)/_components/document-preview-dialog";
import {
  deleteCrawledPageAction,
  getPageContentAction,
  type PagePreviewContent,
} from "@/app/actions/sources";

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
  /** Dedup key (`external_id`) — used to key status + linked files. */
  url: string;
  /** Human/citable URL to display and link to. Equals `url` except for feed
   * entries, where `url` is the guid and this is the entry's link. */
  displayUrl: string;
  title: string | null;
  status: string | null;
  /** Pre-formatted "2 personnummer · 5 e-postadresser", null when clean/unscanned. */
  piiLabel: string | null;
  fetchedAt: string;
  /** Feed-entry metadata (null/empty for crawled pages). */
  published?: string | null;
  author?: string | null;
  categories?: string[];
  /** Collections (kunskapsytor) this URL is indexed into. */
  collections: { slug: string; name: string }[];
};

type PreviewLabels = {
  empty: string;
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
  piiHeading: string;
  piiSection: string;
  piiKindLabels: Record<string, string>;
};

type Labels = {
  empty: string;
  emptyWithFiles: string;
  fileFilterActive: string;
  clearFileFilter: string;
  piiBadgeAria: string;
  piiFilterAvailable: string;
  piiFilterActive: string;
  piiClearFilter: string;
  /** Chip labels keyed by filter value ("any" + each kind). */
  piiOptionLabels: Record<string, string>;
  columnTitle: string;
  columnUrl: string;
  columnCollections: string;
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
  sourceId,
  canExcludeFromCrawls,
  pages,
  linkedFiles,
  fileCountLabels,
  labels,
  pagination,
  fileFilter,
  piiFilter,
}: {
  sourceId: string;
  /** False for feed sources — the feed runner ignores exclude patterns. */
  canExcludeFromCrawls: boolean;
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
  piiFilter?: {
    active: string | null;
    total: number;
    options: { value: string; href: string }[];
    clearHref: string;
  };
}) {
  const tDelete = useTranslations("Sources.indexedPages.delete");
  const tCommon = useTranslations("Common");
  const router = useRouter();
  const [dialogPageUrl, setDialogPageUrl] = useState<string | null>(null);
  const [dialogPageTitle, setDialogPageTitle] = useState<string | null>(null);
  const [previewPage, setPreviewPage] = useState<SerializedPage | null>(null);
  const [previewContent, setPreviewContent] = useState<PagePreviewContent | null>(null);
  const [previewLoading, startPreviewTransition] = useTransition();
  const [deletePage, setDeletePage] = useState<SerializedPage | null>(null);
  const [excludeFromCrawls, setExcludeFromCrawls] = useState(true);
  const [deleting, setDeleting] = useState(false);

  function openPagePreview(p: SerializedPage) {
    setPreviewPage(p);
    setPreviewContent(null);
    startPreviewTransition(async () => {
      const next = await getPageContentAction(p.id);
      setPreviewContent(next);
    });
  }

  async function onConfirmDelete() {
    if (!deletePage) return;
    setDeleting(true);
    try {
      await deleteCrawledPageAction({
        sourceId,
        url: deletePage.url,
        excludeFromFutureCrawls: canExcludeFromCrawls && excludeFromCrawls,
      });
      toast.success(tDelete("toastDeleted"));
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tDelete("toastFailed"));
    } finally {
      setDeleting(false);
      setDeletePage(null);
    }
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

  const piiBar =
    piiFilter && (piiFilter.active || piiFilter.total > 0) ? (
      <div className="border-border-subtle bg-surface-2/60 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border px-3 py-2 text-[12px]">
        <span className="text-muted-foreground inline-flex items-center gap-1.5">
          <ShieldAlert className="text-warning size-3.5 shrink-0" aria-hidden />
          {piiFilter.active ? labels.piiFilterActive : labels.piiFilterAvailable}
        </span>
        <span className="flex flex-wrap items-center gap-1.5">
          {piiFilter.options.map((option) => (
            <Link
              key={option.value}
              href={option.href}
              className={cn(
                "rounded-md border px-2 py-0.5 text-[11px] transition-colors",
                piiFilter.active === option.value
                  ? "border-warning/50 bg-warning/10 text-foreground font-medium"
                  : "border-border-subtle text-muted-foreground hover:text-foreground hover:bg-surface-2",
              )}
            >
              {labels.piiOptionLabels[option.value] ?? option.value}
            </Link>
          ))}
        </span>
        {piiFilter.active ? (
          <Link
            href={piiFilter.clearHref}
            className="hover:text-brand ml-auto shrink-0 font-medium transition-colors hover:underline"
          >
            {labels.piiClearFilter}
          </Link>
        ) : null}
      </div>
    ) : null;

  if (pages.length === 0) {
    return (
      <div className="grid gap-2">
        {filterBar}
        {piiBar}
        <div className="border-border-subtle text-muted-foreground rounded-lg border border-dashed px-4 py-8 text-center text-[12px]">
          {fileFilter?.active ? labels.emptyWithFiles : labels.empty}
        </div>
      </div>
    );
  }

  const dialogFiles = dialogPageUrl ? (linkedFiles[dialogPageUrl] ?? []) : [];

  const columns: ColumnDef<SerializedPage>[] = [
    {
      id: "status",
      header: () => <span className="sr-only">{tCommon("status")}</span>,
      cell: ({ row }) => <StatusDot status={row.original.status} labels={labels.statusLabels} />,
      meta: { width: "w-8" },
    },
    {
      id: "pii",
      header: () => <span className="sr-only">{labels.piiBadgeAria}</span>,
      cell: ({ row }) =>
        row.original.piiLabel ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <span aria-label={labels.piiBadgeAria} className="inline-flex">
                  <ShieldAlert className="text-warning size-3.5" aria-hidden />
                </span>
              }
            />
            <TooltipContent side="top">{row.original.piiLabel}</TooltipContent>
          </Tooltip>
        ) : null,
      meta: { width: "w-8" },
    },
    {
      id: "title",
      header: labels.columnTitle,
      cell: ({ row }) => (
        <button
          type="button"
          onClick={() => openPagePreview(row.original)}
          className="hover:text-brand block w-full cursor-pointer truncate text-left font-medium tracking-[-0.005em] transition-colors"
        >
          {row.original.title ?? (
            <span className="text-muted-foreground italic">{labels.noTitle}</span>
          )}
        </button>
      ),
      meta: { width: "w-[26%]", truncate: true },
    },
    {
      id: "url",
      header: labels.columnUrl,
      cell: ({ row }) => (
        <a
          href={row.original.displayUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="text-muted-foreground hover:text-brand flex items-center gap-1 font-mono text-[12px] transition-colors"
          title={row.original.displayUrl}
        >
          <span className="truncate">{row.original.displayUrl}</span>
          <ExternalLink className="size-3 shrink-0" aria-hidden />
        </a>
      ),
      meta: { width: "w-[24%]", truncate: true },
    },
    {
      id: "collections",
      header: labels.columnCollections,
      cell: ({ row }) => <CollectionBadges collections={row.original.collections} />,
      meta: { width: "w-[18%]" },
    },
    {
      id: "fetched",
      header: labels.columnFetched,
      cell: ({ row }) => row.original.fetchedAt,
      meta: {
        width: "w-32",
        align: "right",
        cellClassName: "text-muted-foreground text-right font-mono text-[11px] whitespace-nowrap",
      },
    },
    {
      id: "files",
      header: labels.columnFiles,
      cell: ({ row }) => {
        const files = linkedFiles[row.original.url] ?? [];
        return files.length > 0 ? (
          // A real button so the linked-files dialog is keyboard-reachable.
          <Badge
            variant="secondary"
            className="cursor-pointer text-[10px]"
            render={
              <button
                type="button"
                aria-label={`${labels.columnFiles}: ${files.length}`}
                onClick={() => {
                  setDialogPageUrl(row.original.url);
                  setDialogPageTitle(row.original.title);
                }}
              />
            }
          >
            {files.length}
          </Badge>
        ) : (
          <span className="text-muted-foreground text-[11px]">0</span>
        );
      },
      meta: { width: "w-24", align: "right" },
    },
    {
      id: "actions",
      header: () => <span className="sr-only">{tCommon("actions")}</span>,
      cell: ({ row }) => {
        const fileCount = fileCountLabels[row.original.url];
        return (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button variant="ghost" size="icon-sm" className="cursor-pointer">
                  <MoreHorizontal />
                </Button>
              }
            />
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => openPagePreview(row.original)}>
                <Eye />
                {labels.viewContent}
              </DropdownMenuItem>
              {fileCount ? (
                <DropdownMenuItem
                  onClick={() => {
                    setDialogPageUrl(row.original.url);
                    setDialogPageTitle(row.original.title);
                  }}
                >
                  <FileText />
                  {fileCount}
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuSeparator />
              <DropdownMenuItem
                variant="destructive"
                onClick={() => {
                  setExcludeFromCrawls(true);
                  setDeletePage(row.original);
                }}
              >
                <Trash2 />
                {tDelete("menuLabel")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        );
      },
      meta: { width: "w-12", align: "right" },
    },
  ];

  const paginationFooter = (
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
  );

  return (
    <>
      {filterBar}
      {piiBar}
      <DataTable
        columns={columns}
        data={pages}
        getRowId={(p) => p.id}
        rowClassName={() => "hover:bg-surface-2"}
        footer={paginationFooter}
      />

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

      <ConfirmDialog
        open={!!deletePage}
        onOpenChange={(open) => {
          if (!open) setDeletePage(null);
        }}
        contentClassName="sm:max-w-md"
        title={tDelete("title")}
        description={tDelete("description")}
        destructive
        pending={deleting}
        confirmLabel={deleting ? tDelete("deleting") : tDelete("confirm")}
        onConfirm={onConfirmDelete}
      >
        <div className="grid gap-3">
          <p className="text-muted-foreground truncate font-mono text-[11px]">
            {deletePage?.displayUrl}
          </p>
          {canExcludeFromCrawls ? (
            <Label className="flex items-center gap-2 text-[12px] font-normal">
              <Checkbox
                checked={excludeFromCrawls}
                onCheckedChange={(checked) => setExcludeFromCrawls(checked === true)}
              />
              {tDelete("excludeLabel")}
            </Label>
          ) : null}
        </div>
      </ConfirmDialog>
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
  const t = useTranslations("Sources.indexedPages.linkedFiles");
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
            {pageTitle ? t("titleFromPage", { title: pageTitle }) : t("title")}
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
                      aria-label={t("openOriginal")}
                      title={t("openOriginal")}
                    >
                      <ExternalLink className="size-3.5" />
                    </a>
                  </div>
                </div>
                <div className="bg-muted/20 flex-1 overflow-y-auto p-4">
                  <DocumentPreviewBody
                    state={
                      loading
                        ? { kind: "loading" }
                        : content
                          ? { kind: "markdown", markdown: content }
                          : { kind: "empty" }
                    }
                  />
                </div>
              </>
            ) : (
              <div className="text-muted-foreground flex flex-1 items-center justify-center text-sm">
                {t("selectPrompt")}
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
  const state: DocumentPreviewState = loading
    ? { kind: "loading" }
    : content?.rawText
      ? { kind: "markdown", markdown: content.rawText }
      : { kind: "empty", description: labels.empty };

  const meta =
    p?.published || p?.author || (p?.categories && p.categories.length > 0) ? (
      <>
        {p.published ? <span>{p.published}</span> : null}
        {p.author ? <span>· {p.author}</span> : null}
        {p.categories && p.categories.length > 0 ? (
          <span className="flex flex-wrap gap-1">
            {p.categories.slice(0, 6).map((c) => (
              <Badge key={c} variant="secondary" className="text-[10px]">
                {c}
              </Badge>
            ))}
          </span>
        ) : null}
      </>
    ) : undefined;

  return (
    <DocumentPreviewDialog
      open={open}
      onOpenChange={onOpenChange}
      title={p?.title ?? p?.displayUrl ?? ""}
      originalUrl={p?.displayUrl}
      download={
        p && content?.rawText
          ? { text: content.rawText, filename: `${p.title ?? "page"}.md` }
          : null
      }
      meta={meta}
      state={state}
      before={
        content && content.piiOccurrences.length > 0 ? (
          <PiiOccurrencesPanel occurrences={content.piiOccurrences} labels={labels} />
        ) : null
      }
      extra={
        content?.overview ? <OverviewSections overview={content.overview} labels={labels} /> : null
      }
    />
  );
}

/**
 * Personal-data evidence at the top of a page preview: each flagged value
 * highlighted in its surrounding text, mirroring the personuppgifter register
 * so the operator recognizes the same warning.
 */
function PiiOccurrencesPanel({
  occurrences,
  labels,
}: {
  occurrences: NonNullable<PagePreviewContent["piiOccurrences"]>;
  labels: PreviewLabels;
}) {
  return (
    <section className="border-warning/30 bg-warning-muted/40 grid gap-3 rounded-lg border p-4">
      <h3 className="text-warning flex items-center gap-2 text-[12px] font-semibold tracking-wide uppercase">
        <ShieldAlert className="size-3.5" aria-hidden />
        {labels.piiHeading}
      </h3>
      <ul className="grid gap-2.5">
        {occurrences.map((o, i) => (
          <li key={`${o.kind}-${o.value}-${i}`} className="grid gap-1">
            <div className="flex items-center gap-2 text-[11px]">
              <Badge variant="warning" className="text-[10px]">
                {labels.piiKindLabels[o.kind] ?? o.kind}
              </Badge>
              {o.sectionLabel ? (
                <span className="text-muted-foreground">
                  {labels.piiSection} ”{o.sectionLabel}”
                </span>
              ) : null}
            </div>
            <p className="border-border-strong bg-surface-2 text-fg-2 overflow-hidden rounded-md border-l-2 px-3 py-2 font-mono text-[12px] leading-relaxed">
              <span className="text-muted-foreground">{o.snippet.before}</span>
              <mark className="bg-warning-muted text-warning rounded px-1 py-0.5 font-medium">
                {o.snippet.match}
              </mark>
              <span className="text-muted-foreground">{o.snippet.after}</span>
            </p>
          </li>
        ))}
      </ul>
    </section>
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

function CollectionBadges({ collections }: { collections: { slug: string; name: string }[] }) {
  if (collections.length === 0) {
    return <span className="text-muted-foreground/60 text-[12px]">—</span>;
  }
  const shown = collections.slice(0, 2);
  const overflow = collections.length - shown.length;
  return (
    <div className="flex flex-wrap items-center gap-1">
      {shown.map((c) => (
        <Badge
          key={c.slug}
          variant="outline"
          className="max-w-[12rem] truncate text-[11px]"
          render={<Link href={`/collections/${c.slug}`} title={c.name} />}
        >
          {c.name}
        </Badge>
      ))}
      {overflow > 0 ? (
        <span
          className="text-muted-foreground text-[11px]"
          title={collections.map((c) => c.name).join(", ")}
        >
          +{overflow}
        </span>
      ) : null}
    </div>
  );
}

function StatusDot({ status, labels }: { status: string | null; labels: Record<string, string> }) {
  const dotClass =
    status === "indexed" || status === "unchanged"
      ? "bg-success"
      : status?.startsWith("skipped_")
        ? // Skipped (robots-disallowed, or an auth-gated/gone discovered link) is
          // an expected outcome, not a crawl error — amber, not red.
          "bg-warning"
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
