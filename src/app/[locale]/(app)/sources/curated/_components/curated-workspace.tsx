"use client";

/**
 * Curated knowledge-space editor. Left: the document tree (concept-id ordered).
 * Right: the selected doc's frontmatter form + TipTap markdown editor + broken-
 * link warnings. Markdown is the source of truth; unknown frontmatter keys are
 * preserved across edits (merged back on save) so OKF round-trips.
 */
import * as React from "react";
import { useFormatter, useLocale, useNow, useTranslations } from "next-intl";
import { toast } from "sonner";
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  FileText,
  Folder,
  Link2,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react";

import { Link, useRouter } from "@/i18n/navigation";
import {
  deleteCuratedDocAction,
  getCuratedDocAction,
  listCuratedDocsAction,
  renameCuratedDocAction,
  upsertCuratedDocAction,
} from "@/app/actions/sources";
import { suggestCuratedDocAction } from "@/app/actions/curated-authoring";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { FormDialog } from "@/components/ui/form-dialog";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Autocomplete, TagCombobox } from "@/components/ui/creatable-combobox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { AppLocale } from "@/i18n/routing";
import {
  getCuratedTemplate,
  listCuratedTemplates,
  renderSkeleton,
} from "@/lib/curated-templates/scaffold";
import { SourceClassificationEditor } from "@/components/sources/source-classification";
import { type ActorLabelData } from "@/components/ui/actor-label";
import { CreatedByMeta } from "@/components/ui/created-by";
import type { AuthorityTier } from "@/lib/authority/tiers";
import type { SensitivityLevel } from "@/lib/confidentiality/levels";
import type { ServiceRef } from "@/lib/services/relations";
import { ServiceChips } from "@/app/[locale]/(app)/_components/service-refs";
import { MarkdownEditor, type ConceptOption } from "./markdown-editor";
import { MarkdownMark } from "./markdown-mark";

export type CuratedDocSummary = {
  conceptId: string;
  title: string | null;
  status: string;
  /** Wall-clock of the doc's last save (ISO) — bumped on every upsert. */
  updatedAt: string;
  type: string;
  tags: string[];
};

type LoadedDoc = {
  conceptId: string;
  type: string;
  title: string;
  description: string;
  resource: string;
  tags: string[];
  body: string;
  /** Frontmatter keys we don't surface as fields — preserved on save. */
  extraFrontmatter: Record<string, unknown>;
  brokenLinks: string[];
};

const KNOWN_KEYS = new Set(["type", "title", "description", "resource", "tags"]);

// Folder tree built from concept ids: `services/permits/building` →
// folder `services` › folder `permits` › doc `building`.
type TreeNode =
  | { type: "folder"; name: string; path: string; children: TreeNode[] }
  | { type: "doc"; name: string; doc: CuratedDocSummary };

function buildDocTree(docs: CuratedDocSummary[]): TreeNode[] {
  type Raw = { folders: Map<string, Raw>; docs: { name: string; doc: CuratedDocSummary }[] };
  const root: Raw = { folders: new Map(), docs: [] };
  for (const d of docs) {
    const segs = d.conceptId.split("/");
    const leaf = segs.pop() ?? d.conceptId;
    let cur = root;
    for (const seg of segs) {
      let next = cur.folders.get(seg);
      if (!next) {
        next = { folders: new Map(), docs: [] };
        cur.folders.set(seg, next);
      }
      cur = next;
    }
    cur.docs.push({ name: leaf, doc: d });
  }
  const collator = new Intl.Collator("sv");
  function toNodes(raw: Raw, prefix: string): TreeNode[] {
    const folders: TreeNode[] = [...raw.folders.entries()]
      .sort((a, b) => collator.compare(a[0], b[0]))
      .map(([name, child]) => {
        const path = prefix ? `${prefix}/${name}` : name;
        return { type: "folder", name, path, children: toNodes(child, path) };
      });
    const docs: TreeNode[] = raw.docs
      .sort((a, b) => collator.compare(a.name, b.name))
      .map((x) => ({ type: "doc", name: x.name, doc: x.doc }));
    return [...folders, ...docs];
  }
  return toNodes(root, "");
}

export type CuratedInitialDoc = {
  conceptId: string;
  title: string | null;
  frontmatter: Record<string, unknown>;
  body: string;
  brokenLinks: string[];
};

/** Map a loaded doc (server or client) into editor field state. Pure. */
function toLoadedDoc(d: CuratedInitialDoc): LoadedDoc {
  const fm = d.frontmatter;
  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fm)) if (!KNOWN_KEYS.has(k)) extra[k] = v;
  const tags = Array.isArray(fm.tags)
    ? (fm.tags as unknown[]).filter((x): x is string => typeof x === "string")
    : [];
  return {
    conceptId: d.conceptId,
    type: typeof fm.type === "string" ? fm.type : "document",
    title: typeof fm.title === "string" ? fm.title : (d.title ?? ""),
    description: typeof fm.description === "string" ? fm.description : "",
    resource: typeof fm.resource === "string" ? fm.resource : "",
    tags,
    body: d.body,
    extraFrontmatter: extra,
    brokenLinks: d.brokenLinks,
  };
}

/**
 * Update `?doc=` without a Next navigation (keeps the URL shareable, no reload).
 * `push` adds a history entry (following an intra-link, so Back returns to the
 * previous doc); otherwise it replaces the current entry (tree browsing).
 */
function syncDocUrl(conceptId: string | null, push: boolean) {
  if (typeof window === "undefined") return;
  const url = conceptId
    ? `${window.location.pathname}?doc=${encodeURIComponent(conceptId)}`
    : window.location.pathname;
  if (push) window.history.pushState(null, "", url);
  else window.history.replaceState(window.history.state, "", url);
}

export function CuratedWorkspace({
  sourceId,
  sourceName,
  collectionName,
  collectionSlug,
  authorityTier,
  sensitivity,
  createdAt,
  createdBy,
  createdByIsSelf,
  initialDocs,
  initialDoc,
  helperAvailable,
  services,
}: {
  sourceId: string;
  sourceName: string;
  collectionName: string | null;
  collectionSlug: string;
  authorityTier: AuthorityTier;
  sensitivity: SensitivityLevel;
  /** Source creation time (ISO). */
  createdAt: string;
  /** Resolved creator (from the audit log), or null when unknown. */
  createdBy: ActorLabelData | null;
  createdByIsSelf: boolean;
  initialDocs: CuratedDocSummary[];
  initialDoc: CuratedInitialDoc | null;
  /** Whether a deployment helper model is configured (gates the Assist panel). */
  helperAvailable: boolean;
  services: ServiceRef[];
}) {
  const t = useTranslations("Curated");
  const tClass = useTranslations("Classification");
  const format = useFormatter();
  const now = useNow();
  const router = useRouter();
  const initialLoaded = initialDoc ? toLoadedDoc(initialDoc) : null;
  const [docs, setDocs] = React.useState<CuratedDocSummary[]>(initialDocs);
  const [selected, setSelected] = React.useState<string | null>(initialDoc?.conceptId ?? null);
  const [loaded, setLoaded] = React.useState<LoadedDoc | null>(initialLoaded);
  const [body, setBody] = React.useState(initialLoaded?.body ?? "");
  const [dirty, setDirty] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  // Wall-clock of the last save in this session — stamps the "Sparad · HH:MM"
  // status. Null falls back to the selected doc's stored modified time.
  const [lastSavedAt, setLastSavedAt] = React.useState<string | null>(null);
  const [newOpen, setNewOpen] = React.useState(false);
  const [assistOpen, setAssistOpen] = React.useState(false);
  // Required sections the latest assist draft left empty — shown as a callout
  // over the editor until the operator saves or navigates away.
  const [assistMissing, setAssistMissing] = React.useState<string[]>([]);
  const [renameOpen, setRenameOpen] = React.useState(false);
  const [confirmDelete, setConfirmDelete] = React.useState(false);
  const [collapsedFolders, setCollapsedFolders] = React.useState<Set<string>>(new Set());
  const importRef = React.useRef<HTMLInputElement>(null);

  const concepts: ConceptOption[] = docs
    .filter((d) => d.conceptId !== selected)
    .map((d) => ({ conceptId: d.conceptId, title: d.title }));

  // Distinct types + tags already in the space — suggestions for the editor's
  // free-text `type` field and the tag combobox.
  const typeSuggestions = React.useMemo(
    () => [...new Set(docs.map((d) => d.type).filter(Boolean))].sort(),
    [docs],
  );
  const tagSuggestions = React.useMemo(
    () => [...new Set(docs.flatMap((d) => d.tags))].sort(),
    [docs],
  );

  const tree = React.useMemo(() => buildDocTree(docs), [docs]);

  // Saved-status stamp for the editor header: this session's save wins, else the
  // selected doc's stored last-save time.
  const savedTime = loaded
    ? (lastSavedAt ?? docs.find((d) => d.conceptId === loaded.conceptId)?.updatedAt ?? null)
    : null;

  // Space-level recency for the sidebar meta block: the latest save across docs.
  const lastEditedAt = React.useMemo(() => {
    let max: string | null = null;
    for (const d of docs) if (!max || d.updatedAt > max) max = d.updatedAt;
    return max;
  }, [docs]);

  function toggleFolder(path: string) {
    setCollapsedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  const refreshDocs = React.useCallback(async () => {
    const list = await listCuratedDocsAction(sourceId);
    setDocs(
      list.map((d) => ({
        conceptId: d.conceptId,
        title: d.title,
        status: d.status,
        updatedAt: new Date(d.updatedAt).toISOString(),
        type: d.type,
        tags: d.tags,
      })),
    );
  }, [sourceId]);

  const loadDoc = React.useCallback(
    async (conceptId: string | null) => {
      // Always await first so no setState runs synchronously within the effect.
      const result = await (conceptId
        ? getCuratedDocAction(sourceId, conceptId)
        : Promise.resolve(null));
      if (!conceptId || !result) {
        setLoaded(null);
        return;
      }
      const next = toLoadedDoc({
        conceptId,
        title: result.doc.title,
        frontmatter: result.doc.frontmatter,
        body: result.doc.body,
        brokenLinks: result.brokenLinks,
      });
      setLoaded(next);
      setBody(result.doc.body);
      setDirty(false);
    },
    [sourceId],
  );

  const select = React.useCallback(
    (conceptId: string | null, push = false) => {
      syncDocUrl(conceptId, push);
      setSelected(conceptId);
      setLastSavedAt(null);
      setAssistMissing([]);
      void loadDoc(conceptId);
    },
    [loadDoc],
  );

  // Load an AI-drafted document into the editor as an unsaved doc. It is not
  // added to the tree until the operator Saves (which upserts it like any edit).
  const applyDraft = React.useCallback(
    (
      draft: {
        conceptId: string;
        frontmatter: { type: string; title: string; description?: string; tags?: string[] };
        body: string;
      },
      missing: string[],
    ) => {
      syncDocUrl(draft.conceptId, false);
      setSelected(draft.conceptId);
      setLastSavedAt(null);
      setLoaded({
        conceptId: draft.conceptId,
        type: draft.frontmatter.type,
        title: draft.frontmatter.title,
        description: draft.frontmatter.description ?? "",
        resource: "",
        tags: draft.frontmatter.tags ?? [],
        body: draft.body,
        extraFrontmatter: {},
        brokenLinks: [],
      });
      setBody(draft.body);
      setDirty(true);
      setAssistMissing(missing);
    },
    [],
  );

  // Follow an internal OKF link (click in the editor): open the target doc with
  // a new history entry (Back returns here), or warn if it no longer exists
  // (a broken link, which OKF tolerates).
  const navigateToConcept = React.useCallback(
    (conceptId: string) => {
      if (docs.some((d) => d.conceptId === conceptId)) select(conceptId, true);
      else toast.error(t("editor.linkBroken", { conceptId }));
    },
    [docs, select, t],
  );

  // Back/Forward: load the doc named by the URL's `?doc=` (no extra history push).
  React.useEffect(() => {
    function onPopState() {
      const docId = new URLSearchParams(window.location.search).get("doc");
      setSelected(docId);
      void loadDoc(docId);
    }
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [loadDoc]);

  function patch(field: "type" | "title" | "description" | "resource", value: string) {
    setLoaded((prev) => (prev ? { ...prev, [field]: value } : prev));
    setDirty(true);
  }

  function setTags(tags: string[]) {
    setLoaded((prev) => (prev ? { ...prev, tags } : prev));
    setDirty(true);
  }

  async function save() {
    if (!loaded) return;
    if (!loaded.type.trim()) {
      toast.error(t("editor.typeRequired"));
      return;
    }
    setSaving(true);
    try {
      const tags = loaded.tags.map((s) => s.trim()).filter(Boolean);
      const frontmatter: Record<string, unknown> = {
        ...loaded.extraFrontmatter,
        type: loaded.type.trim(),
      };
      if (loaded.title.trim()) frontmatter.title = loaded.title.trim();
      if (loaded.description.trim()) frontmatter.description = loaded.description.trim();
      if (loaded.resource.trim()) frontmatter.resource = loaded.resource.trim();
      if (tags.length > 0) frontmatter.tags = tags;
      await upsertCuratedDocAction(sourceId, { conceptId: loaded.conceptId, frontmatter, body });
      toast.success(t("editor.saved"));
      setDirty(false);
      setAssistMissing([]);
      await refreshDocs();
      await loadDoc(loaded.conceptId); // refresh broken-link warnings
      setLastSavedAt(new Date().toISOString());
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("editor.saveFailed"));
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (!selected) return;
    try {
      await deleteCuratedDocAction(sourceId, { conceptId: selected });
      toast.success(t("editor.deleted"));
      const remaining = docs.filter((d) => d.conceptId !== selected);
      setDocs(remaining);
      select(remaining[0]?.conceptId ?? null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("editor.deleteFailed"));
    }
  }

  async function rename(newConceptId: string) {
    if (!selected) return;
    await renameCuratedDocAction(sourceId, { oldConceptId: selected, newConceptId });
    await refreshDocs();
    select(newConceptId);
  }

  async function onImport(file: File) {
    try {
      const res = await fetch(`/api/curated/${sourceId}/import`, { method: "POST", body: file });
      if (!res.ok) {
        const detail = await res.json().catch(() => null);
        throw new Error(detail?.error ?? `HTTP ${res.status}`);
      }
      const result = (await res.json()) as { upserted: number; deleted: number };
      toast.success(t("import.done", { upserted: result.upserted, deleted: result.deleted }));
      await refreshDocs();
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("import.failed"));
    }
  }

  function renderTree(nodes: TreeNode[], depth: number): React.ReactNode {
    return nodes.map((node) => {
      const indent = { paddingLeft: `${depth * 12 + 8}px` };
      if (node.type === "folder") {
        const open = !collapsedFolders.has(node.path);
        return (
          <React.Fragment key={`f:${node.path}`}>
            <button
              type="button"
              onClick={() => toggleFolder(node.path)}
              aria-expanded={open}
              style={indent}
              className="text-muted-foreground hover:bg-muted/50 flex shrink-0 items-center gap-1.5 rounded-md py-2 pr-2 text-left text-sm"
            >
              <ChevronRight
                aria-hidden
                className={`size-3.5 shrink-0 transition-transform ${open ? "rotate-90" : ""}`}
              />
              <Folder className="size-4 shrink-0" />
              <span className="truncate">{node.name}</span>
            </button>
            {open ? renderTree(node.children, depth + 1) : null}
          </React.Fragment>
        );
      }
      const isSelected = node.doc.conceptId === selected;
      return (
        <button
          key={`d:${node.doc.conceptId}`}
          type="button"
          aria-current={isSelected ? "true" : undefined}
          onClick={() => select(node.doc.conceptId)}
          style={indent}
          className={`flex w-full min-w-0 shrink-0 items-center gap-2 rounded-md py-2 pr-2 text-left text-sm ${
            isSelected ? "bg-sidebar-accent text-brand font-semibold" : "hover:bg-muted/50"
          }`}
        >
          <FileText
            className={`size-4 shrink-0 ${isSelected ? "text-brand" : "text-muted-foreground"}`}
          />
          <span className="min-w-0 truncate">{node.doc.title || node.name}</span>
          {node.doc.type ? (
            <span
              className={`ml-auto shrink-0 rounded border px-1 py-px font-mono text-[9px] tracking-wide uppercase ${
                isSelected
                  ? "border-brand/30 bg-brand-muted text-brand-strong"
                  : "border-border-soft text-muted-foreground"
              }`}
            >
              {node.doc.type}
            </span>
          ) : null}
        </button>
      );
    });
  }

  return (
    // Fill the inset minus the h-12 topbar; panes scroll internally.
    <div className="flex h-[calc(100svh-3rem)] min-h-0 w-full">
      <aside className="border-border-subtle bg-background flex w-72 shrink-0 flex-col gap-3 overflow-hidden border-r p-4">
        <div className="px-1">
          <Link
            href="/sources/curated"
            className="text-muted-foreground hover:text-foreground mb-3 inline-flex items-center gap-1.5 text-sm transition-colors"
          >
            <ChevronLeft className="size-4" /> {t("backToList")}
          </Link>
          <div className="flex items-start gap-3">
            <span className="bg-brand-muted text-brand-strong grid size-10 shrink-0 place-items-center rounded-xl">
              <MarkdownMark className="w-6" />
            </span>
            <div className="min-w-0">
              <div className="truncate text-base font-semibold" title={sourceName}>
                {sourceName}
              </div>
              {collectionName ? (
                <div className="text-muted-foreground truncate text-xs">
                  {t("headerMeta", { collection: collectionName, count: docs.length })}
                </div>
              ) : null}
              <ServiceChips services={services} anchor="knowledge" compact className="mt-1" />
            </div>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Button
            size="lg"
            variant="outline"
            className="gap-2 bg-transparent"
            onClick={() => importRef.current?.click()}
          >
            <Download className="size-4" /> {t("tree.import")}
          </Button>
          <Button
            size="lg"
            variant="outline"
            className="gap-2 bg-transparent"
            nativeButton={false}
            render={<a href={`/api/curated/${sourceId}/export`} />}
          >
            <Upload className="size-4" /> {t("tree.export")}
          </Button>
        </div>
        <Button
          size="lg"
          variant="outline"
          className="text-foreground w-full gap-2 bg-transparent font-medium"
          onClick={() => setNewOpen(true)}
        >
          <Plus className="size-4" /> {t("tree.newDoc")}
        </Button>
        {helperAvailable ? (
          <Button
            size="lg"
            className="w-full gap-2 font-medium"
            onClick={() => setAssistOpen(true)}
          >
            <Sparkles className="size-4" /> {t("assist.action")}
          </Button>
        ) : null}
        <div className="border-border-subtle grid gap-2 border-t pt-3">
          <div className="text-muted-foreground px-1 font-mono text-[10px] tracking-[0.08em] uppercase">
            {tClass("title")}
          </div>
          <SourceClassificationEditor
            orientation="vertical"
            sourceId={sourceId}
            collectionSlug={collectionSlug}
            authorityTier={authorityTier}
            sensitivity={sensitivity}
          />
        </div>
        <div className="border-border-subtle grid gap-0.5 border-t px-1 pt-3">
          <CreatedByMeta
            createdAtIso={createdAt}
            createdBy={createdBy}
            createdByIsSelf={createdByIsSelf}
          />
          {lastEditedAt ? (
            <span
              className="text-muted-foreground text-[12px]"
              title={format.dateTime(new Date(lastEditedAt), {
                dateStyle: "medium",
                timeStyle: "short",
              })}
            >
              {t("meta.lastEdited", {
                time: format.relativeTime(new Date(lastEditedAt), now),
              })}
            </span>
          ) : null}
        </div>
        <div className="text-muted-foreground px-1 pt-2 font-mono text-[10px] tracking-[0.08em] uppercase">
          {t("tree.documentsLabel")}
        </div>
        <input
          ref={importRef}
          type="file"
          accept=".zip,application/zip"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void onImport(file);
            e.target.value = "";
          }}
        />
        <nav className="-mx-1 flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-1">
          {docs.length === 0 ? (
            <p className="text-muted-foreground px-2 py-6 text-center text-xs">{t("tree.empty")}</p>
          ) : (
            renderTree(tree, 0)
          )}
        </nav>
      </aside>

      <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {loaded ? (
          <>
            <div className="border-border-subtle flex shrink-0 items-center justify-between gap-3 border-b px-6 py-3 md:px-10">
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                <span className="font-mono text-[13px]">
                  {loaded.conceptId.split("/").map((seg, i, segs) =>
                    i < segs.length - 1 ? (
                      <span key={i}>
                        <span className="text-muted-foreground">{seg}</span>
                        <span className="text-border-strong px-1">/</span>
                      </span>
                    ) : (
                      <span key={i} className="text-foreground">
                        {seg}
                      </span>
                    ),
                  )}
                  <span className="text-muted-foreground">.md</span>
                </span>
                {dirty ? (
                  <span className="text-muted-foreground text-[12px]">
                    {t("editor.unsavedStatus")}
                  </span>
                ) : (
                  <span className="text-success inline-flex items-center gap-1 text-[12px]">
                    <Check className="size-3.5" strokeWidth={2.5} aria-hidden />
                    {t("editor.savedStatus")}
                    {savedTime ? (
                      // Relative, not clock time — the stored stamp can be days
                      // old, and a bare "14:32" would read as "saved just now".
                      <span
                        className="text-muted-foreground"
                        title={format.dateTime(new Date(savedTime), {
                          dateStyle: "medium",
                          timeStyle: "short",
                        })}
                      >
                        · {format.relativeTime(new Date(savedTime), now)}
                      </span>
                    ) : null}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={t("rename.action")}
                  title={t("rename.action")}
                  onClick={() => setRenameOpen(true)}
                >
                  <Pencil className="size-4" />
                </Button>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={t("editor.delete")}
                  title={t("editor.delete")}
                  onClick={() => setConfirmDelete(true)}
                >
                  <Trash2 className="size-4" />
                </Button>
                <Button onClick={save} disabled={saving || !dirty}>
                  {saving ? t("editor.saving") : t("editor.save")}
                </Button>
              </div>
            </div>

            <div className="grid min-h-0 flex-1 content-start gap-5 overflow-y-auto px-6 py-6 md:px-10">
              {assistMissing.length > 0 ? (
                <div className="border-brand/30 bg-brand-muted text-brand-strong flex items-start gap-2 rounded-md border px-3 py-2 text-xs">
                  <Sparkles className="mt-px size-4 shrink-0" aria-hidden />
                  <span>
                    {t("assist.missing")}: {assistMissing.join(", ")}
                  </span>
                </div>
              ) : null}
              {loaded.brokenLinks.length > 0 ? (
                <div className="border-warning/30 bg-warning-muted text-warning rounded-md border px-3 py-2 text-xs">
                  {t("editor.brokenLinks")}: {loaded.brokenLinks.join(", ")}
                </div>
              ) : null}

              <div className="border-border bg-card rounded-2xl border">
                <div className="border-border bg-muted flex flex-wrap items-center gap-2 rounded-t-2xl border-b px-6 py-4">
                  <span className="text-brand-strong font-mono text-[11px] tracking-[0.08em]">
                    +++ {t("editor.metaTitle")}
                  </span>
                  <span className="text-muted-foreground text-[13px]">{t("editor.metaHint")}</span>
                </div>
                <div className="grid gap-x-5 gap-y-5 p-6 md:grid-cols-2">
                  <div className="grid gap-2">
                    <Label htmlFor="fm-type" className="font-semibold">
                      {t("editor.type")}
                    </Label>
                    {/* Free-text type, but dressed as a select to match the design:
                      a leading status dot + trailing chevron frame the Autocomplete. */}
                    <div className="relative">
                      <span
                        aria-hidden
                        className="bg-brand pointer-events-none absolute top-1/2 left-(--control-px) z-10 size-2 -translate-y-1/2 rounded-full"
                      />
                      <Autocomplete
                        id="fm-type"
                        value={loaded.type}
                        onChange={(v) => patch("type", v)}
                        items={typeSuggestions}
                        ariaLabel={t("editor.type")}
                        placeholder={t("editor.typePlaceholder")}
                        maxLength={100}
                        className="bg-background rounded-xl pr-9 pl-8"
                      />
                      <ChevronDown
                        aria-hidden
                        className="text-muted-foreground pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2"
                      />
                    </div>
                  </div>
                  <div className="grid gap-2">
                    <Label htmlFor="fm-title" className="font-semibold">
                      {t("editor.title")}
                    </Label>
                    <Input
                      id="fm-title"
                      value={loaded.title}
                      onChange={(e) => patch("title", e.target.value)}
                      className="bg-background rounded-xl"
                    />
                  </div>
                  <div className="grid gap-2 md:col-span-2">
                    <Label htmlFor="fm-desc" className="font-semibold">
                      {t("editor.description")}
                    </Label>
                    <Textarea
                      id="fm-desc"
                      rows={2}
                      value={loaded.description}
                      onChange={(e) => patch("description", e.target.value)}
                      className="bg-background rounded-xl"
                    />
                  </div>
                  <div className="grid gap-2">
                    <Label htmlFor="fm-resource" className="font-semibold">
                      {t("editor.resource")}
                      <span className="text-muted-foreground font-mono text-[10px] font-normal tracking-[0.08em] uppercase">
                        {t("editor.resourceOptional")}
                      </span>
                    </Label>
                    <div className="relative">
                      <Link2
                        aria-hidden
                        className="text-muted-foreground pointer-events-none absolute top-1/2 left-(--control-px) size-4 -translate-y-1/2"
                      />
                      <Input
                        id="fm-resource"
                        value={loaded.resource}
                        onChange={(e) => patch("resource", e.target.value)}
                        placeholder={t("editor.resourcePlaceholder")}
                        className="bg-background rounded-xl pl-10"
                      />
                    </div>
                  </div>
                  <div className="grid gap-2">
                    <Label htmlFor="fm-tags" className="font-semibold">
                      {t("editor.tags")}
                    </Label>
                    <TagCombobox
                      value={loaded.tags}
                      onChange={setTags}
                      suggestions={tagSuggestions}
                      placeholder={t("editor.tagsPlaceholder")}
                      createLabel={(q) => t("editor.tagsCreate", { tag: q })}
                      emptyText={t("editor.tagsEmpty")}
                      className="bg-background min-h-(--control-h) rounded-xl"
                      chipClassName="bg-brand-muted text-brand-strong rounded-md"
                    />
                  </div>
                </div>
              </div>

              <MarkdownEditor
                key={loaded.conceptId}
                initialMarkdown={loaded.body}
                concepts={concepts}
                currentConceptId={loaded.conceptId}
                onNavigate={navigateToConcept}
                onChange={(md) => {
                  setBody(md);
                  setDirty(true);
                }}
              />
            </div>
          </>
        ) : (
          <div className="flex flex-1 items-center justify-center p-6 md:px-10">
            <div className="text-muted-foreground grid w-full place-items-center rounded-lg border border-dashed px-6 py-16 text-sm">
              {t("editor.noSelection", { source: sourceName })}
            </div>
          </div>
        )}
      </section>

      <NewDocDialog
        open={newOpen}
        onOpenChange={setNewOpen}
        existing={docs.map((d) => d.conceptId)}
        typeSuggestions={typeSuggestions}
        onCreate={async (conceptId, type, body, tags) => {
          const frontmatter: Record<string, unknown> = { type };
          if (tags.length > 0) frontmatter.tags = tags;
          await upsertCuratedDocAction(sourceId, { conceptId, frontmatter, body });
          await refreshDocs();
          select(conceptId);
        }}
      />

      <AssistDialog
        open={assistOpen}
        onOpenChange={setAssistOpen}
        onApply={(draft, missing) => {
          applyDraft(draft, missing);
          setAssistOpen(false);
        }}
      />

      <RenameDocDialog
        key={selected ?? "none"}
        open={renameOpen}
        onOpenChange={setRenameOpen}
        current={selected}
        existing={docs.map((d) => d.conceptId)}
        onRename={rename}
      />

      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={t("editor.confirmDeleteTitle")}
        description={t("editor.confirmDeleteBody", { conceptId: selected ?? "" })}
        confirmLabel={t("editor.delete")}
        cancelLabel={t("editor.cancel")}
        destructive
        onConfirm={remove}
      />
    </div>
  );
}

/** Sentinel select value for "no template" (blank document). */
const BLANK_TEMPLATE = "__blank";

function NewDocDialog({
  open,
  onOpenChange,
  existing,
  typeSuggestions,
  onCreate,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  existing: string[];
  typeSuggestions: string[];
  onCreate: (conceptId: string, type: string, body: string, tags: string[]) => Promise<void>;
}) {
  const t = useTranslations("Curated.newDoc");
  const locale = useLocale() as AppLocale;
  const templates = React.useMemo(() => listCuratedTemplates(locale), [locale]);
  const [templateId, setTemplateId] = React.useState(BLANK_TEMPLATE);
  const [conceptId, setConceptId] = React.useState("");
  const [type, setType] = React.useState("document");
  const [submitting, setSubmitting] = React.useState(false);

  function close() {
    onOpenChange(false);
    setTimeout(() => {
      setTemplateId(BLANK_TEMPLATE);
      setConceptId("");
      setType("document");
      setSubmitting(false);
    }, 200);
  }

  // Picking a template sets the OKF `type` and, when the concept id is still
  // empty, seeds its prefix (`incidents/`) so the operator just types the leaf.
  function pickTemplate(id: string) {
    setTemplateId(id);
    if (id === BLANK_TEMPLATE) return;
    const template = getCuratedTemplate(id);
    if (!template) return;
    setType(template.type);
    setConceptId((prev) => (prev.trim() ? prev : `${template.conceptIdPrefix}/`));
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    const id = conceptId.trim();
    if (!id) return;
    if (existing.includes(id)) {
      toast.error(t("exists"));
      return;
    }
    const template = templateId === BLANK_TEMPLATE ? undefined : getCuratedTemplate(templateId);
    const body = template ? renderSkeleton(template, locale) : "";
    const tags = template?.suggestedTags ?? [];
    setSubmitting(true);
    try {
      await onCreate(id, type.trim() || "document", body, tags);
      close();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("failed"));
      setSubmitting(false);
    }
  }

  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(next) : close())}
      title={t("title")}
      description={t("description")}
      onSubmit={onSubmit}
      submitLabel={submitting ? t("creating") : t("create")}
      submitting={submitting}
      submitDisabled={!conceptId.trim()}
    >
      <div className="grid gap-2">
        <Label htmlFor="new-template">{t("templateLabel")}</Label>
        <Select value={templateId} onValueChange={(v) => v && pickTemplate(v as string)}>
          <SelectTrigger id="new-template" className="w-full">
            <SelectValue>
              {(v: unknown) =>
                v === BLANK_TEMPLATE
                  ? t("templateBlank")
                  : (templates.find((x) => x.id === v)?.title ?? "")
              }
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={BLANK_TEMPLATE}>{t("templateBlank")}</SelectItem>
            {templates.map((tpl) => (
              <SelectItem key={tpl.id} value={tpl.id}>
                {tpl.title}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {templateId !== BLANK_TEMPLATE ? (
          <p className="text-muted-foreground text-xs">
            {templates.find((x) => x.id === templateId)?.description}
          </p>
        ) : null}
      </div>
      <div className="grid gap-2">
        <Label htmlFor="new-concept-id">{t("conceptIdLabel")}</Label>
        <Input
          id="new-concept-id"
          value={conceptId}
          onChange={(e) => setConceptId(e.target.value)}
          placeholder="services/permits/building"
          className="font-mono"
        />
      </div>
      <div className="grid gap-2">
        <Label htmlFor="new-type">{t("typeLabel")}</Label>
        <Autocomplete
          id="new-type"
          value={type}
          onChange={setType}
          items={typeSuggestions}
          ariaLabel={t("typeLabel")}
          maxLength={100}
        />
      </div>
    </FormDialog>
  );
}

type AssistDraft = {
  conceptId: string;
  frontmatter: { type: string; title: string; description?: string; tags?: string[] };
  body: string;
};

/**
 * AI-assisted drafting: pick a template, describe what to capture in plain
 * words, and the helper model returns a structured OKF draft (loaded into the
 * editor unsaved, with any uncovered required sections flagged). Mirrors the
 * goal-first space-setup assistant; saving is the operator's existing Save.
 */
function AssistDialog({
  open,
  onOpenChange,
  onApply,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onApply: (draft: AssistDraft, missing: string[]) => void;
}) {
  const t = useTranslations("Curated.assist");
  const locale = useLocale() as AppLocale;
  const templates = React.useMemo(() => listCuratedTemplates(locale), [locale]);
  const [templateId, setTemplateId] = React.useState(templates[0]?.id ?? "note");
  const [brief, setBrief] = React.useState("");
  const [submitting, setSubmitting] = React.useState(false);

  function close() {
    onOpenChange(false);
    setTimeout(() => {
      setBrief("");
      setSubmitting(false);
    }, 200);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (brief.trim().length < 20) return;
    setSubmitting(true);
    try {
      const result = await suggestCuratedDocAction({ templateId, brief: brief.trim(), locale });
      if (!result.ok) {
        toast.error(t("noHelper"));
        setSubmitting(false);
        return;
      }
      onApply(result.draft, result.draft.missing);
      close();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("failed"));
      setSubmitting(false);
    }
  }

  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(next) : close())}
      title={t("title")}
      description={t("description")}
      icon={<Sparkles className="text-brand size-5" />}
      onSubmit={onSubmit}
      submitLabel={submitting ? t("drafting") : t("draft")}
      submitting={submitting}
      submitDisabled={brief.trim().length < 20}
    >
      <div className="grid gap-2">
        <Label htmlFor="assist-template">{t("templateLabel")}</Label>
        <Select value={templateId} onValueChange={(v) => v && setTemplateId(v as string)}>
          <SelectTrigger id="assist-template" className="w-full">
            <SelectValue>
              {(v: unknown) => templates.find((x) => x.id === v)?.title ?? ""}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {templates.map((tpl) => (
              <SelectItem key={tpl.id} value={tpl.id}>
                {tpl.title}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="grid gap-2">
        <Label htmlFor="assist-brief">{t("briefLabel")}</Label>
        <Textarea
          id="assist-brief"
          rows={6}
          value={brief}
          onChange={(e) => setBrief(e.target.value)}
          placeholder={t("briefPlaceholder")}
        />
      </div>
    </FormDialog>
  );
}

function RenameDocDialog({
  open,
  onOpenChange,
  current,
  existing,
  onRename,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  current: string | null;
  existing: string[];
  onRename: (newConceptId: string) => Promise<void>;
}) {
  const t = useTranslations("Curated.rename");
  const [conceptId, setConceptId] = React.useState(current ?? "");
  const [submitting, setSubmitting] = React.useState(false);

  function close() {
    onOpenChange(false);
    setTimeout(() => {
      setConceptId(current ?? "");
      setSubmitting(false);
    }, 200);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    const id = conceptId.trim();
    if (!id || id === current) {
      close();
      return;
    }
    if (existing.includes(id)) {
      toast.error(t("exists"));
      return;
    }
    setSubmitting(true);
    try {
      await onRename(id);
      close();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("failed"));
      setSubmitting(false);
    }
  }

  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(next) : close())}
      title={t("title")}
      description={t("description")}
      onSubmit={onSubmit}
      submitLabel={submitting ? t("renaming") : t("submit")}
      submitting={submitting}
      submitDisabled={!conceptId.trim() || conceptId.trim() === current}
    >
      <div className="grid gap-2">
        <Label htmlFor="rename-concept-id">{t("conceptIdLabel")}</Label>
        <Input
          id="rename-concept-id"
          value={conceptId}
          onChange={(e) => setConceptId(e.target.value)}
          className="font-mono"
        />
      </div>
    </FormDialog>
  );
}
