"use client";

/**
 * Curated knowledge-space editor. Left: the document tree (concept-id ordered).
 * Right: the selected doc's frontmatter form + TipTap markdown editor + broken-
 * link warnings. Markdown is the source of truth; unknown frontmatter keys are
 * preserved across edits (merged back on save) so OKF round-trips.
 */
import * as React from "react";
import { useFormatter, useTranslations } from "next-intl";
import { toast } from "sonner";
import {
  ArrowLeft,
  Check,
  ChevronRight,
  FilePen,
  FileText,
  Folder,
  FolderInput,
  FolderOutput,
  Plus,
  Trash2,
} from "lucide-react";

import { Link, useRouter } from "@/i18n/navigation";
import {
  deleteCuratedDocAction,
  getCuratedDocAction,
  listCuratedDocsAction,
  renameCuratedDocAction,
  upsertCuratedDocAction,
} from "@/app/actions/sources";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { FormDialog } from "@/components/ui/form-dialog";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Autocomplete, TagCombobox } from "@/components/ui/creatable-combobox";
import { MarkdownEditor, type ConceptOption } from "./markdown-editor";
import { MarkdownMark } from "./markdown-mark";

export type CuratedDocSummary = {
  conceptId: string;
  title: string | null;
  status: string;
  modifiedAt: string | null;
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
  initialDocs,
  initialDoc,
}: {
  sourceId: string;
  sourceName: string;
  collectionName: string | null;
  initialDocs: CuratedDocSummary[];
  initialDoc: CuratedInitialDoc | null;
}) {
  const t = useTranslations("Curated");
  const format = useFormatter();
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
  // selected doc's stored modified time.
  const savedTime = loaded
    ? (lastSavedAt ?? docs.find((d) => d.conceptId === loaded.conceptId)?.modifiedAt ?? null)
    : null;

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
        modifiedAt: d.modifiedAt ? new Date(d.modifiedAt).toISOString() : null,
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
      void loadDoc(conceptId);
    },
    [loadDoc],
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
              className="text-muted-foreground hover:bg-muted/50 flex shrink-0 items-center gap-1.5 rounded-md py-1.5 pr-2 text-left text-sm"
            >
              <ChevronRight
                aria-hidden
                className={`size-3 shrink-0 transition-transform ${open ? "rotate-90" : ""}`}
              />
              <Folder className="size-3.5 shrink-0" />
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
          className={`flex w-full min-w-0 shrink-0 items-center gap-1.5 rounded-md py-1.5 pr-2 text-left text-sm ${
            isSelected
              ? "bg-sidebar-accent text-sidebar-accent-foreground font-semibold"
              : "hover:bg-muted/50"
          }`}
        >
          <FileText
            className={`size-3.5 shrink-0 ${isSelected ? "text-brand" : "text-muted-foreground"}`}
          />
          <span className="min-w-0 truncate">{node.doc.title || node.name}</span>
          {node.doc.type ? (
            <span className="border-border-soft text-muted-foreground ml-auto shrink-0 rounded border px-1 py-px font-mono text-[9px] tracking-wide uppercase">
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
      <aside className="border-border-subtle bg-card/40 flex w-72 shrink-0 flex-col gap-2 overflow-hidden border-r p-3">
        <div className="px-1">
          <Link
            href="/sources/curated"
            className="text-muted-foreground hover:text-foreground mb-2.5 inline-flex items-center gap-1 text-xs transition-colors"
          >
            <ArrowLeft className="size-3" /> {t("backToList")}
          </Link>
          <div className="flex items-start gap-2.5">
            <span className="bg-brand-muted text-brand-strong grid size-9 shrink-0 place-items-center rounded-lg">
              <MarkdownMark className="w-[22px]" />
            </span>
            <div className="min-w-0">
              <div className="truncate text-sm font-semibold" title={sourceName}>
                {sourceName}
              </div>
              {collectionName ? (
                <div className="text-muted-foreground truncate text-[11px]">
                  {t("headerMeta", { collection: collectionName, count: docs.length })}
                </div>
              ) : null}
            </div>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Button
            size="sm"
            variant="outline"
            className="justify-center gap-1.5"
            onClick={() => importRef.current?.click()}
          >
            <FolderInput className="size-3.5" /> {t("tree.import")}
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="justify-center gap-1.5"
            nativeButton={false}
            render={<a href={`/api/curated/${sourceId}/export`} />}
          >
            <FolderOutput className="size-3.5" /> {t("tree.export")}
          </Button>
        </div>
        <Button
          size="sm"
          className="w-full justify-center gap-1.5"
          onClick={() => setNewOpen(true)}
        >
          <Plus className="size-3.5" /> {t("tree.newDoc")}
        </Button>
        <div className="text-muted-foreground px-1 pt-1 font-mono text-[10px] tracking-[0.08em] uppercase">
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

      <section className="grid min-w-0 flex-1 content-start gap-3 overflow-y-auto px-6 py-6 md:px-10">
        {loaded ? (
          <>
            <div className="flex items-center justify-between gap-3">
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                <span className="text-foreground font-mono text-[13px]">
                  {loaded.conceptId}
                  <span className="text-muted-foreground">.md</span>
                </span>
                <span aria-hidden className="text-muted-foreground">
                  ·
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
                      <span className="text-muted-foreground">
                        ·{" "}
                        {format.dateTime(new Date(savedTime), {
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </span>
                    ) : null}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={t("rename.action")}
                  title={t("rename.action")}
                  onClick={() => setRenameOpen(true)}
                >
                  <FilePen className="size-3.5" />
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={t("editor.delete")}
                  title={t("editor.delete")}
                  onClick={() => setConfirmDelete(true)}
                >
                  <Trash2 className="size-3.5" />
                </Button>
                <Button size="sm" onClick={save} disabled={saving || !dirty}>
                  {saving ? t("editor.saving") : t("editor.save")}
                </Button>
              </div>
            </div>

            {loaded.brokenLinks.length > 0 ? (
              <div className="border-warning/30 bg-warning-muted text-warning rounded-md border px-3 py-2 text-xs">
                {t("editor.brokenLinks")}: {loaded.brokenLinks.join(", ")}
              </div>
            ) : null}

            <div className="border-border bg-card grid gap-3 rounded-xl border p-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-brand-strong font-mono text-[10px] tracking-[0.08em] uppercase">
                  +++ {t("editor.metaTitle")}
                </span>
                <span className="text-muted-foreground text-[12px]">{t("editor.metaHint")}</span>
              </div>
              <div className="grid gap-3 md:grid-cols-2">
                <div className="grid gap-1.5">
                  <Label htmlFor="fm-type">{t("editor.type")}</Label>
                  <Autocomplete
                    id="fm-type"
                    value={loaded.type}
                    onChange={(v) => patch("type", v)}
                    items={typeSuggestions}
                    ariaLabel={t("editor.type")}
                    placeholder={t("editor.typePlaceholder")}
                    maxLength={100}
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="fm-title">{t("editor.title")}</Label>
                  <Input
                    id="fm-title"
                    value={loaded.title}
                    onChange={(e) => patch("title", e.target.value)}
                  />
                </div>
                <div className="grid gap-1.5 md:col-span-2">
                  <Label htmlFor="fm-desc">{t("editor.description")}</Label>
                  <Textarea
                    id="fm-desc"
                    rows={2}
                    value={loaded.description}
                    onChange={(e) => patch("description", e.target.value)}
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="fm-resource">{t("editor.resource")}</Label>
                  <Input
                    id="fm-resource"
                    value={loaded.resource}
                    onChange={(e) => patch("resource", e.target.value)}
                    placeholder={t("editor.resourcePlaceholder")}
                  />
                  <p className="text-muted-foreground text-[11px]">{t("editor.resourceHelp")}</p>
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="fm-tags">{t("editor.tags")}</Label>
                  <TagCombobox
                    value={loaded.tags}
                    onChange={setTags}
                    suggestions={tagSuggestions}
                    placeholder={t("editor.tagsPlaceholder")}
                    createLabel={(q) => t("editor.tagsCreate", { tag: q })}
                    emptyText={t("editor.tagsEmpty")}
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
          </>
        ) : (
          <div className="text-muted-foreground grid place-items-center rounded-lg border border-dashed py-16 text-sm">
            {t("editor.noSelection", { source: sourceName })}
          </div>
        )}
      </section>

      <NewDocDialog
        open={newOpen}
        onOpenChange={setNewOpen}
        existing={docs.map((d) => d.conceptId)}
        typeSuggestions={typeSuggestions}
        onCreate={async (conceptId, type) => {
          await upsertCuratedDocAction(sourceId, {
            conceptId,
            frontmatter: { type },
            body: "",
          });
          await refreshDocs();
          select(conceptId);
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
  onCreate: (conceptId: string, type: string) => Promise<void>;
}) {
  const t = useTranslations("Curated.newDoc");
  const [conceptId, setConceptId] = React.useState("");
  const [type, setType] = React.useState("document");
  const [submitting, setSubmitting] = React.useState(false);

  function close() {
    onOpenChange(false);
    setTimeout(() => {
      setConceptId("");
      setType("document");
      setSubmitting(false);
    }, 200);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    const id = conceptId.trim();
    if (!id) return;
    if (existing.includes(id)) {
      toast.error(t("exists"));
      return;
    }
    setSubmitting(true);
    try {
      await onCreate(id, type.trim() || "document");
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
