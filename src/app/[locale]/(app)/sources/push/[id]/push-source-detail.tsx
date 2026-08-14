"use client";

import { useCallback, useEffect, useMemo, useState, useTransition } from "react";
import {
  ChevronRight,
  Folder,
  FolderTree,
  List,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
} from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { toast } from "sonner";

import { useRouter } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/form-dialog";
import { CopyRow } from "@/components/ui/copy-row";
import { Input } from "@/components/ui/input";
import {
  deletePushSourceAction,
  getPageContentAction,
  listPushDocumentsAction,
  pushSourceProgressAction,
  retryFailedPushDocumentsAction,
  setPushSourcePausedAction,
} from "@/app/actions/sources";
import {
  DocumentPreviewDialog,
  type DocumentPreviewState,
} from "@/app/[locale]/(app)/_components/document-preview-dialog";
import type { PushDocumentRow } from "@/lib/data-sources/documents";
import { PII_KINDS, type PiiCounts } from "@/lib/pii/kinds";
import type { PiiFilter } from "@/lib/pii/list";
import { buildFolderTree, type FolderNode } from "@/lib/data-sources/folder-tree";
import { NewApiKeyDialog } from "@/app/[locale]/(app)/_components/new-api-key-dialog";
import type { CollectionOption } from "@/app/[locale]/(app)/_components/scope-fields";
import type { ServiceRef } from "@/lib/services/relations";
import { AffectedServicesWarning } from "@/app/[locale]/(app)/_components/service-refs";

type Counts = { pending: number; indexing: number; ready: number; failed: number };
type DocStatus = keyof Counts;

const PAGE_SIZE = 25;
// Tree view drops pagination and groups one fetched window into folders, so it
// pulls a larger slice. Past this, the operator falls back to flat + search.
const TREE_FETCH_LIMIT = 200;
type DocView = "flat" | "tree";
const STATUS_FILTERS: Array<DocStatus | "all"> = ["all", "pending", "indexing", "ready", "failed"];

function statusBadgeVariant(
  status: DocStatus,
): "secondary" | "outline" | "default" | "destructive" {
  if (status === "ready") return "default";
  if (status === "failed") return "destructive";
  return "secondary";
}

function PiiIndicator({
  counts,
  t,
}: {
  counts: PiiCounts | null;
  t: ReturnType<typeof useTranslations>;
}) {
  if (!counts) return null;
  const parts = PII_KINDS.filter((kind) => (counts[kind] ?? 0) > 0).map((kind) =>
    t(`kind.${kind}`, { count: counts[kind]! }),
  );
  if (parts.length === 0) return null;
  return (
    <span title={parts.join(" · ")} aria-label={t("badgeAria")} className="inline-flex shrink-0">
      <ShieldAlert className="text-warning size-3.5" aria-hidden />
    </span>
  );
}

export function PushSourceDetail({
  id,
  name,
  collectionId,
  paused,
  counts,
  endpointPath,
  wizardCollections,
  services,
}: {
  id: string;
  name: string;
  collectionId: string;
  paused: boolean;
  counts: Counts;
  endpointPath: string;
  wizardCollections: CollectionOption[];
  services: ServiceRef[];
}) {
  const t = useTranslations("Sources.push");
  const tPii = useTranslations("Sources.indexedPages.pii");
  const format = useFormatter();
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [confirmingPause, setConfirmingPause] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const [view, setView] = useState<DocView>("flat");
  const [statusFilter, setStatusFilter] = useState<DocStatus | "all">("all");
  const [piiFilter, setPiiFilter] = useState<PiiFilter | "off">("off");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [docs, setDocs] = useState<{ items: PushDocumentRow[]; total: number }>({
    items: [],
    total: 0,
  });
  const [previewDoc, setPreviewDoc] = useState<PushDocumentRow | null>(null);
  const [previewContent, setPreviewContent] = useState<string | null>(null);
  const [previewLoading, startPreviewTransition] = useTransition();

  const openPreview = useCallback((doc: PushDocumentRow) => {
    setPreviewDoc(doc);
    setPreviewContent(null);
    startPreviewTransition(async () => {
      const content = await getPageContentAction(doc.id);
      setPreviewContent(content?.rawText ?? null);
    });
  }, []);

  // Status board state. Seeded by the server render, kept fresh by the poll
  // below, and re-adopted whenever a server re-render (router.refresh /
  // revalidatePath) delivers a new counts prop. Adopting during render
  // (guarded so it converges) is React's documented "store info from
  // previous renders" pattern — see LiveEvalRun.
  const [liveCounts, setLiveCounts] = useState(counts);
  const [adoptedCounts, setAdoptedCounts] = useState(counts);
  if (counts !== adoptedCounts) {
    setAdoptedCounts(counts);
    setLiveCounts(counts);
  }

  const inflight = liveCounts.pending + liveCounts.indexing > 0;

  const loadDocs = useCallback(async () => {
    return listPushDocumentsAction(id, {
      status: statusFilter === "all" ? undefined : statusFilter,
      pii: piiFilter === "off" ? undefined : piiFilter,
      search: search.trim() || undefined,
      limit: view === "tree" ? TREE_FETCH_LIMIT : PAGE_SIZE,
      offset: view === "tree" ? 0 : page * PAGE_SIZE,
    });
  }, [id, statusFilter, piiFilter, search, page, view]);

  useEffect(() => {
    let active = true;
    loadDocs().then((result) => {
      if (active) setDocs(result);
    });
    return () => {
      active = false;
    };
  }, [loadDocs]);

  // Always-on status poll — 5 s while documents are inflight, 10 s idle,
  // paused while the tab is hidden (mirrors LiveEvalRun). Always-on so a push
  // run STARTING against an idle page becomes visible without a reload; the
  // document list + server-rendered bits refresh while active and once more
  // on the active→idle transition.
  useEffect(() => {
    let alive = true;
    let wasActive = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    function schedule(ms: number) {
      if (timer) clearTimeout(timer);
      timer = setTimeout(poll, ms);
    }
    async function poll() {
      if (document.hidden) return; // resumed by the visibility handler
      try {
        const next = await pushSourceProgressAction(id);
        if (!alive) return;
        setLiveCounts(next);
        const active = next.pending + next.indexing > 0;
        if (active || (wasActive && !active)) {
          loadDocs().then((result) => {
            if (alive) setDocs(result);
          });
          router.refresh();
        }
        wasActive = active;
        schedule(active ? 5_000 : 10_000);
      } catch {
        if (alive) schedule(10_000);
      }
    }
    function onVisibility() {
      if (document.hidden) {
        if (timer) clearTimeout(timer);
        timer = null;
      } else {
        poll();
      }
    }
    document.addEventListener("visibilitychange", onVisibility);
    // The server render just delivered fresh counts — start with a delay
    // instead of an immediate duplicate fetch.
    schedule(5_000);
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [id, loadDocs, router]);

  function runAction(fn: () => Promise<unknown>, successMsg: string) {
    startTransition(async () => {
      try {
        await fn();
        toast.success(successMsg);
        setDocs(await loadDocs());
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("detail.errorToast"));
      }
    });
  }

  async function onConfirmDelete() {
    setDeleting(true);
    try {
      await deletePushSourceAction(id);
      toast.success(t("detail.deletedToast"));
      router.replace("/sources/push");
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("detail.errorToast"));
    } finally {
      setDeleting(false);
      setConfirmingDelete(false);
    }
  }

  const pageCount = Math.max(1, Math.ceil(docs.total / PAGE_SIZE));
  const tree = useMemo(() => buildFolderTree(docs.items), [docs.items]);
  const treeTruncated = view === "tree" && docs.total > docs.items.length;

  return (
    <div className="grid gap-6">
      {/* Endpoint */}
      <Card className="grid gap-3 p-4">
        <span className="text-foreground text-sm font-medium">{t("detail.endpointTitle")}</span>
        <CopyRow
          label="POST"
          value={endpointPath}
          copyAria={t("detail.copy")}
          hint={t("detail.endpointHelp")}
        />
      </Card>

      {/* Status board */}
      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {(["pending", "indexing", "ready", "failed"] as const).map((s) => (
          <Card key={s} className="grid gap-2 p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted-foreground text-[12px]">{t(`docStatus.${s}`)}</span>
              {s === "indexing" && inflight ? (
                <span className="text-muted-foreground flex items-center gap-1 text-[11px]">
                  <Loader2 className="size-3 animate-spin" />
                  {t("detail.live")}
                </span>
              ) : null}
            </div>
            <div className="text-foreground text-2xl font-medium tracking-tight">
              {format.number(liveCounts[s])}
            </div>
          </Card>
        ))}
      </section>

      {/* Actions */}
      <div className="flex flex-wrap items-center gap-2">
        {/* Mint a grant pre-scoped to push to this source: name + this
            collection + the `ingest` ability seeded. The dialog reveals the
            bearer once on create, so it works as soon as the operator copies it.
            Still fully editable.

            The service-shaped alternative is a channel with REST intake
            (`set_service_channel_rest_intake`), which puts the credential under
            a service instead of leaving it standalone — see docs/services.md. */}
        <NewApiKeyDialog
          collections={wizardCollections}
          initialName={t("detail.grantNameDefault", { source: name })}
          initialCollectionIds={[collectionId]}
          initialCapabilities={["ingest"]}
          triggerLabel={t("detail.createGrant")}
          triggerSize="sm"
          triggerVariant="outline"
        />
        <Button
          variant="outline"
          size="sm"
          disabled={isPending}
          onClick={() => {
            if (!paused && services.length > 0) {
              setConfirmingPause(true);
              return;
            }
            runAction(
              () => setPushSourcePausedAction(id, !paused),
              paused ? t("detail.resumedToast") : t("detail.pausedToast"),
            );
          }}
        >
          {paused ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
          {paused ? t("detail.resume") : t("detail.pause")}
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={isPending || liveCounts.failed === 0}
          onClick={() =>
            runAction(
              () => retryFailedPushDocumentsAction(id),
              t("detail.retriedToast", { count: liveCounts.failed }),
            )
          }
        >
          <RefreshCw className="size-3.5" />
          {t("detail.retryFailed")}
        </Button>
        <Button
          variant="outline"
          size="sm"
          className="text-destructive"
          disabled={isPending}
          onClick={() => setConfirmingDelete(true)}
        >
          <Trash2 className="size-3.5" />
          {t("detail.delete")}
        </Button>
      </div>

      {/* Documents */}
      <Card className="grid gap-4 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-foreground text-sm font-medium">{t("detail.docsTitle")}</span>
          <div className="flex items-center gap-2">
            <div className="border-border flex items-center gap-0.5 rounded-md border p-0.5">
              <Button
                variant={view === "flat" ? "secondary" : "ghost"}
                size="sm"
                className="h-7 gap-1.5 text-[12px]"
                onClick={() => setView("flat")}
              >
                <List className="size-3.5" />
                {t("detail.flatView")}
              </Button>
              <Button
                variant={view === "tree" ? "secondary" : "ghost"}
                size="sm"
                className="h-7 gap-1.5 text-[12px]"
                onClick={() => setView("tree")}
              >
                <FolderTree className="size-3.5" />
                {t("detail.treeView")}
              </Button>
            </div>
            <div className="relative">
              <Search className="text-muted-foreground absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2" />
              <Input
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(0);
                }}
                placeholder={t("detail.docsSearchPlaceholder")}
                className="h-8 w-64 pl-8 text-[13px]"
              />
            </div>
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {STATUS_FILTERS.map((s) => (
            <Button
              key={s}
              variant={statusFilter === s ? "secondary" : "ghost"}
              size="sm"
              className="h-7 text-[12px]"
              onClick={() => {
                setStatusFilter(s);
                setPage(0);
              }}
            >
              {s === "all" ? t("detail.statusAll") : t(`docStatus.${s}`)}
            </Button>
          ))}
          {(["any", ...PII_KINDS] as const).map((value) => (
            <Button
              key={value}
              variant={piiFilter === value ? "secondary" : "ghost"}
              size="sm"
              className="h-7 text-[12px]"
              onClick={() => {
                setPiiFilter((current) => (current === value ? "off" : value));
                setPage(0);
              }}
            >
              {value === "any" ? (
                <>
                  <ShieldAlert className="size-3.5" aria-hidden />
                  {t("detail.piiFilter")}
                </>
              ) : (
                tPii(`kindLabel.${value}`)
              )}
            </Button>
          ))}
        </div>

        {docs.items.length === 0 ? (
          <div className="text-muted-foreground py-8 text-center text-[13px]">
            <p className="text-foreground font-medium">{t("detail.noDocuments")}</p>
            <p className="mt-1">{t("detail.noDocumentsDetail")}</p>
          </div>
        ) : view === "tree" ? (
          <div className="grid gap-1">
            {treeTruncated ? (
              <p className="text-muted-foreground pb-1 text-[12px]">
                {t("detail.treeTruncated", { shown: docs.items.length, total: docs.total })}
              </p>
            ) : null}
            <FolderTreeView node={tree} depth={0} onOpen={openPreview} />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead>
                <tr className="text-muted-foreground border-border border-b text-left text-[12px]">
                  <th className="py-2 pr-3 font-medium">{t("detail.colExternalId")}</th>
                  <th className="py-2 pr-3 font-medium">{t("detail.colTitle")}</th>
                  <th className="py-2 pr-3 font-medium">{t("detail.colStatus")}</th>
                  <th className="py-2 font-medium">{t("detail.colUpdated")}</th>
                </tr>
              </thead>
              <tbody>
                {docs.items.map((doc) => (
                  <tr key={doc.id} className="border-border/60 border-b last:border-0">
                    <td className="max-w-[220px] py-2 pr-3 font-mono text-[12px]">
                      <button
                        type="button"
                        onClick={() => openPreview(doc)}
                        className="hover:text-brand block w-full cursor-pointer truncate text-left transition-colors"
                      >
                        {doc.externalId}
                      </button>
                    </td>
                    <td className="max-w-[260px] truncate py-2 pr-3">
                      <span className="inline-flex max-w-full items-center gap-1.5">
                        {doc.title ? (
                          <button
                            type="button"
                            onClick={() => openPreview(doc)}
                            className="hover:text-brand cursor-pointer truncate text-left transition-colors"
                          >
                            {doc.title}
                          </button>
                        ) : (
                          "—"
                        )}
                        <PiiIndicator counts={doc.piiCounts} t={tPii} />
                      </span>
                    </td>
                    <td className="py-2 pr-3">
                      <Badge
                        variant={statusBadgeVariant(doc.status)}
                        title={doc.error ?? undefined}
                      >
                        {t(`docStatus.${doc.status}`)}
                      </Badge>
                    </td>
                    <td className="text-muted-foreground py-2 text-[12px]">
                      {format.dateTime(new Date(doc.updatedAt), {
                        dateStyle: "medium",
                        timeStyle: "short",
                      })}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {view === "flat" && pageCount > 1 ? (
          <div className="flex items-center justify-between">
            <Button
              variant="outline"
              size="sm"
              disabled={page === 0}
              onClick={() => setPage((p) => Math.max(0, p - 1))}
            >
              {t("pagination.previous")}
            </Button>
            <span className="text-muted-foreground text-[12px]">
              {t("pagination.page", { page: page + 1 })}
            </span>
            <Button
              variant="outline"
              size="sm"
              disabled={page >= pageCount - 1}
              onClick={() => setPage((p) => Math.min(pageCount - 1, p + 1))}
            >
              {t("pagination.next")}
            </Button>
          </div>
        ) : null}
      </Card>

      <ConfirmDialog
        open={confirmingDelete}
        onOpenChange={setConfirmingDelete}
        title={t("detail.deleteConfirmTitle")}
        descriptionClassName="grid gap-2"
        description={
          <>
            <span>{t("detail.deleteConfirmBody")}</span>
            <AffectedServicesWarning services={services} anchor="knowledge" />
          </>
        }
        destructive
        pending={deleting}
        confirmLabel={t("detail.confirmDelete")}
        onConfirm={onConfirmDelete}
      />
      <ConfirmDialog
        open={confirmingPause}
        onOpenChange={setConfirmingPause}
        title={t("detail.pauseConfirmTitle")}
        descriptionClassName="grid gap-2"
        description={
          <>
            <span>{t("detail.pauseConfirmBody", { name })}</span>
            <AffectedServicesWarning services={services} anchor="knowledge" />
          </>
        }
        pending={isPending}
        confirmLabel={t("detail.confirmPause")}
        onConfirm={() => {
          runAction(() => setPushSourcePausedAction(id, true), t("detail.pausedToast"));
          setConfirmingPause(false);
        }}
      />

      <DocumentPreviewDialog
        open={!!previewDoc}
        onOpenChange={(open) => {
          if (!open) {
            setPreviewDoc(null);
            setPreviewContent(null);
          }
        }}
        title={previewDoc ? (previewDoc.title ?? previewDoc.externalId) : ""}
        originalUrl={previewDoc?.uri}
        download={
          previewDoc && previewContent
            ? {
                text: previewContent,
                filename: downloadFilename(previewDoc),
                mimeType: previewDoc.mimeType,
              }
            : null
        }
        meta={
          previewDoc ? (
            <>
              <Badge
                variant={statusBadgeVariant(previewDoc.status)}
                title={previewDoc.error ?? undefined}
              >
                {t(`docStatus.${previewDoc.status}`)}
              </Badge>
              {previewDoc.path && previewDoc.path.length > 0 ? (
                <span className="inline-flex items-center gap-1">
                  <Folder className="size-3 shrink-0" aria-hidden />
                  {previewDoc.path.join(" / ")}
                </span>
              ) : null}
              <span>{previewDoc.mimeType}</span>
            </>
          ) : undefined
        }
        state={previewState(previewDoc, previewContent, previewLoading, t)}
      />
    </div>
  );
}

const MIME_EXTENSIONS: Record<string, string> = {
  "text/markdown": ".md",
  "text/plain": ".txt",
  "application/json": ".json",
  "text/csv": ".csv",
  "text/html": ".html",
};

/** externalId often already carries an extension (e.g. `report.csv`); only append one when it doesn't. */
function downloadFilename(doc: PushDocumentRow): string {
  const base = doc.title ?? doc.externalId;
  const ext = MIME_EXTENSIONS[doc.mimeType] ?? ".txt";
  return base.toLowerCase().endsWith(ext) ? base : base + ext;
}

/**
 * A push document keeps its raw content from the moment it's accepted, so the
 * preview shows it whenever it exists — even for `pending`/`failed` rows
 * (the status badge in the meta row carries the state, and a failed row's
 * error rides the badge tooltip). The notReady fallback only appears when
 * there is nothing to show yet.
 */
function previewState(
  doc: PushDocumentRow | null,
  content: string | null,
  loading: boolean,
  t: ReturnType<typeof useTranslations>,
): DocumentPreviewState {
  if (!doc || loading) return { kind: "loading" };
  if (content) return { kind: "markdown", markdown: content };
  if (doc.status === "failed") {
    return { kind: "notReady", failed: true, statusLabel: t("docStatus.failed"), error: doc.error };
  }
  if (doc.status !== "ready") {
    return { kind: "notReady", failed: false, statusLabel: t(`docStatus.${doc.status}`) };
  }
  return { kind: "empty" };
}

const INDENT_PX = 16;

/** Renders a folder node's direct documents, then its child folders. */
function FolderTreeView({
  node,
  depth,
  onOpen,
}: {
  node: FolderNode;
  depth: number;
  onOpen: (doc: PushDocumentRow) => void;
}) {
  return (
    <>
      {node.documents.map((doc) => (
        <DocLeaf key={doc.id} doc={doc} depth={depth} onOpen={onOpen} />
      ))}
      {node.childFolders.map((folder) => (
        <FolderRow key={folder.path.join("/")} folder={folder} depth={depth} onOpen={onOpen} />
      ))}
    </>
  );
}

/** A collapsible folder. Top-level folders start expanded. */
function FolderRow({
  folder,
  depth,
  onOpen,
}: {
  folder: FolderNode;
  depth: number;
  onOpen: (doc: PushDocumentRow) => void;
}) {
  const t = useTranslations("Sources.push");
  const [open, setOpen] = useState(depth === 0);
  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="hover:bg-muted/50 flex w-full items-center gap-1.5 rounded-sm py-1.5 text-left text-[13px]"
        style={{ paddingLeft: depth * INDENT_PX }}
      >
        <ChevronRight
          className={`text-muted-foreground size-3.5 shrink-0 transition-transform ${open ? "rotate-90" : ""}`}
        />
        <Folder className="text-muted-foreground size-3.5 shrink-0" />
        <span className="text-foreground truncate font-medium">{folder.name}</span>
        <Badge variant="secondary" className="ml-1 shrink-0">
          {t("detail.folderDocCount", { count: folder.docCount })}
        </Badge>
      </button>
      {open ? <FolderTreeView node={folder} depth={depth + 1} onOpen={onOpen} /> : null}
    </div>
  );
}

/** A single document row inside the tree. Clicking the title opens the preview. */
function DocLeaf({
  doc,
  depth,
  onOpen,
}: {
  doc: PushDocumentRow;
  depth: number;
  onOpen: (doc: PushDocumentRow) => void;
}) {
  const t = useTranslations("Sources.push");
  const format = useFormatter();
  return (
    <div
      className="flex items-center gap-2 py-1.5 text-[13px]"
      // Align under folder labels (chevron + icon ≈ one indent) one level deeper.
      style={{ paddingLeft: depth * INDENT_PX + INDENT_PX + 6 }}
    >
      <button
        type="button"
        onClick={() => onOpen(doc)}
        className="text-foreground hover:text-brand min-w-0 flex-1 cursor-pointer truncate text-left transition-colors"
      >
        {doc.title ?? doc.externalId}
      </button>
      <Badge variant={statusBadgeVariant(doc.status)} title={doc.error ?? undefined}>
        {t(`docStatus.${doc.status}`)}
      </Badge>
      <span className="text-muted-foreground hidden shrink-0 text-[12px] sm:inline">
        {format.dateTime(new Date(doc.updatedAt), { dateStyle: "medium", timeStyle: "short" })}
      </span>
    </div>
  );
}
