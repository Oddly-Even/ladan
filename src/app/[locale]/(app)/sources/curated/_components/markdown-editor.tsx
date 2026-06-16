"use client";

/**
 * TipTap markdown editor for curated docs. Markdown is the source of truth: the
 * `tiptap-markdown` extension parses the initial markdown into the ProseMirror
 * doc and serializes back on every change, so what we store and export stays
 * markdown. Frontmatter is edited separately (not in this prose surface).
 *
 * Remounted per document via a React `key` so switching docs resets content
 * without manual `setContent` syncing.
 */
import * as React from "react";
import { useEditor, EditorContent } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Link from "@tiptap/extension-link";
import { Markdown } from "tiptap-markdown";
import { useTranslations } from "next-intl";
import { Bold, Code, Heading2, Italic, Link2, List, ListOrdered } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { ConceptSuggestionExtension, isConceptSuggestionActive } from "./concept-suggestion";

export type ConceptOption = { conceptId: string; title: string | null };

function ToolbarButton({
  active,
  onClick,
  label,
  children,
}: {
  active?: boolean;
  onClick: () => void;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      aria-pressed={active}
      className={cn(
        "size-7",
        active &&
          "bg-sidebar-accent text-sidebar-accent-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
      )}
      aria-label={label}
      title={label}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

/**
 * Resolve an internal OKF link href (`/abs.md` or `./rel.md`) to a concept id,
 * relative to the linking doc's directory. Returns null for external/non-`.md`
 * targets. Mirrors `resolveLinkTarget` but stays inline so the client bundle
 * doesn't pull in the markdown-AST parser.
 */
function hrefToConceptId(href: string, selfConceptId: string): string | null {
  const url = href.split("#")[0]!.split("?")[0]!;
  if (!url || /^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith("//")) return null;
  if (!/\.md$/i.test(url)) return null;
  const baseDir = selfConceptId.split("/").slice(0, -1);
  const segs = url.startsWith("/") ? url.slice(1).split("/") : [...baseDir, ...url.split("/")];
  const out: string[] = [];
  for (const s of segs) {
    if (s === "" || s === ".") continue;
    if (s === "..") {
      if (out.length === 0) return null;
      out.pop();
      continue;
    }
    out.push(s);
  }
  const id = out.join("/").replace(/\.md$/i, "");
  return id || null;
}

export function MarkdownEditor({
  initialMarkdown,
  onChange,
  concepts,
  currentConceptId,
  onNavigate,
}: {
  initialMarkdown: string;
  onChange: (markdown: string) => void;
  concepts: ConceptOption[];
  currentConceptId: string;
  onNavigate: (conceptId: string) => void;
}) {
  const t = useTranslations("Curated.editor");
  // Snapshot the concept list into the `[[` suggestion. The editor is remounted
  // per document (keyed by concept id), so this is current each time the editor
  // opens; docs added without switching aren't offered until reselect.
  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      StarterKit.configure({
        bulletList: { HTMLAttributes: { class: "list-disc pl-6" } },
        orderedList: { HTMLAttributes: { class: "list-decimal pl-6" } },
      }),
      Link.configure({ openOnClick: false }),
      Markdown.configure({ linkify: false, transformPastedText: true }),
      ConceptSuggestionExtension(concepts),
    ],
    content: initialMarkdown,
    editorProps: {
      attributes: {
        class:
          "prose-curated min-h-[24rem] max-w-none rounded-md border border-border bg-background p-4 text-sm focus:outline-none",
      },
      // Click a link → open the target document in the workspace (internal OKF
      // link) or a new tab (external). Either way prevent the browser from
      // following the raw href, which would 404 and pollute history.
      handleClick(_view, _pos, event) {
        const anchor = (event.target as HTMLElement | null)?.closest?.("a");
        const href = anchor?.getAttribute("href");
        if (!href) return false;
        const id = hrefToConceptId(href, currentConceptId);
        if (id) {
          event.preventDefault();
          onNavigate(id);
          return true;
        }
        if (/^https?:\/\//i.test(href)) {
          event.preventDefault();
          window.open(href, "_blank", "noopener,noreferrer");
          return true;
        }
        return false;
      },
    },
    onUpdate: ({ editor }) =>
      onChange(
        (
          editor.storage as unknown as { markdown: { getMarkdown: () => string } }
        ).markdown.getMarkdown(),
      ),
  });

  if (!editor) return null;

  function insertLinkTrigger() {
    if (!editor) return;
    // Don't stack `[[` if the picker is already open.
    if (isConceptSuggestionActive(editor)) {
      editor.chain().focus().run();
      return;
    }
    editor.chain().focus().insertContent("[[").run();
  }

  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-1">
        <ToolbarButton
          label={t("bold")}
          active={editor.isActive("bold")}
          onClick={() => editor.chain().focus().toggleBold().run()}
        >
          <Bold className="size-3.5" />
        </ToolbarButton>
        <ToolbarButton
          label={t("italic")}
          active={editor.isActive("italic")}
          onClick={() => editor.chain().focus().toggleItalic().run()}
        >
          <Italic className="size-3.5" />
        </ToolbarButton>
        <ToolbarButton
          label={t("heading")}
          active={editor.isActive("heading", { level: 2 })}
          onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
        >
          <Heading2 className="size-3.5" />
        </ToolbarButton>
        <ToolbarButton
          label={t("bulletList")}
          active={editor.isActive("bulletList")}
          onClick={() => editor.chain().focus().toggleBulletList().run()}
        >
          <List className="size-3.5" />
        </ToolbarButton>
        <ToolbarButton
          label={t("orderedList")}
          active={editor.isActive("orderedList")}
          onClick={() => editor.chain().focus().toggleOrderedList().run()}
        >
          <ListOrdered className="size-3.5" />
        </ToolbarButton>
        <ToolbarButton
          label={t("code")}
          active={editor.isActive("codeBlock")}
          onClick={() => editor.chain().focus().toggleCodeBlock().run()}
        >
          <Code className="size-3.5" />
        </ToolbarButton>

        <span className="bg-border mx-1 h-5 w-px" />
        <ToolbarButton label={t("insertLink")} onClick={insertLinkTrigger}>
          <Link2 className="size-3.5" />
        </ToolbarButton>
      </div>
      <EditorContent editor={editor} />
      <p className="text-muted-foreground text-[11px]">{t("linkHint")}</p>
    </div>
  );
}
