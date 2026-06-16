"use client";

/**
 * `[[`-triggered inline autocomplete for intra-document (OKF) links. Built on
 * `@tiptap/suggestion` (the same utility behind the Mention extension) but it
 * inserts a real link MARK — not a mention node — so the result serializes to a
 * plain markdown link `[title](/conceptId.md)` and keeps markdown as the source
 * of truth. The suggestion source is the in-memory concept list, so there is no
 * fetch; only existing concepts are offered, so the link is never broken.
 */
import * as React from "react";
import { Extension, type Editor } from "@tiptap/core";
import { ReactRenderer } from "@tiptap/react";
import Suggestion, {
  SuggestionPluginKey,
  type SuggestionKeyDownProps,
  type SuggestionProps,
} from "@tiptap/suggestion";

import { cn } from "@/lib/utils";
import type { ConceptOption } from "./markdown-editor";

/** Is the `[[` concept picker currently open? Used to avoid re-inserting `[[`. */
export function isConceptSuggestionActive(editor: Editor): boolean {
  const state = SuggestionPluginKey.getState(editor.state) as { active?: boolean } | undefined;
  return !!state?.active;
}

type ConceptListRef = { onKeyDown: (props: SuggestionKeyDownProps) => boolean };

const ConceptList = React.forwardRef<
  ConceptListRef,
  { items: ConceptOption[]; command: (item: ConceptOption) => void }
>(function ConceptList({ items, command }, ref) {
  const [index, setIndex] = React.useState(0);
  const active = items.length ? Math.min(index, items.length - 1) : 0;

  React.useImperativeHandle(
    ref,
    () => ({
      onKeyDown: ({ event }) => {
        if (items.length === 0) return false;
        if (event.key === "ArrowUp") {
          setIndex((active + items.length - 1) % items.length);
          return true;
        }
        if (event.key === "ArrowDown") {
          setIndex((active + 1) % items.length);
          return true;
        }
        if (event.key === "Enter") {
          const item = items[active];
          if (item) command(item);
          return true;
        }
        return false;
      },
    }),
    [items, active, command],
  );

  if (items.length === 0) return null;

  return (
    <div className="border-border bg-popover text-popover-foreground max-h-64 w-72 overflow-auto rounded-md border p-1 shadow-md">
      {items.map((item, i) => (
        <button
          key={item.conceptId}
          type="button"
          className={cn(
            "flex w-full flex-col items-start gap-0.5 rounded-sm px-2 py-1.5 text-left text-sm",
            i === active ? "bg-sidebar-accent text-sidebar-accent-foreground" : "hover:bg-muted/50",
          )}
          onMouseEnter={() => setIndex(i)}
          onMouseDown={(e) => {
            e.preventDefault();
            command(item);
          }}
        >
          <span className="truncate">{item.title || item.conceptId}</span>
          <span className="text-muted-foreground truncate font-mono text-[10px]">
            {item.conceptId}
          </span>
        </button>
      ))}
    </div>
  );
});

export function ConceptSuggestionExtension(concepts: ConceptOption[]) {
  return Extension.create({
    name: "conceptLinkSuggestion",
    // `Mod-k` = Cmd-K on macOS, Ctrl-K on Windows/Linux — the standard
    // insert-link shortcut. Crucially NOT Ctrl-K on macOS (that's the
    // kill-to-end-of-line binding). Inserts `[[` to open the concept picker.
    addKeyboardShortcuts() {
      return {
        "Mod-k": () => {
          // Already open (e.g. Mod-K pressed twice) → no-op, don't stack `[[`.
          if (isConceptSuggestionActive(this.editor)) return true;
          this.editor.chain().focus().insertContent("[[").run();
          return true;
        },
      };
    },
    addProseMirrorPlugins() {
      return [
        Suggestion<ConceptOption>({
          editor: this.editor,
          char: "[[",
          allowSpaces: false,
          startOfLine: false,
          items: ({ query }) => {
            const q = query.toLowerCase();
            return concepts
              .filter((c) => `${c.title ?? ""} ${c.conceptId}`.toLowerCase().includes(q))
              .slice(0, 8);
          },
          command: ({ editor, range, props }) => {
            editor
              .chain()
              .focus()
              .insertContentAt(range, [
                {
                  type: "text",
                  text: props.title || props.conceptId,
                  marks: [{ type: "link", attrs: { href: `/${props.conceptId}.md` } }],
                },
                { type: "text", text: " " },
              ])
              .run();
          },
          render: () => {
            let renderer: ReactRenderer<ConceptListRef> | null = null;

            const position = (rect?: DOMRect | null) => {
              if (!renderer || !rect) return;
              const el = renderer.element as HTMLElement;
              el.style.position = "absolute";
              el.style.top = `${window.scrollY + rect.bottom + 4}px`;
              el.style.left = `${window.scrollX + rect.left}px`;
              el.style.zIndex = "50";
            };

            const propsFor = (props: SuggestionProps<ConceptOption>) => ({
              items: props.items,
              command: (item: ConceptOption) => props.command(item),
            });

            return {
              onStart: (props) => {
                renderer = new ReactRenderer(ConceptList, {
                  props: propsFor(props),
                  editor: props.editor,
                });
                document.body.appendChild(renderer.element as HTMLElement);
                position(props.clientRect?.());
              },
              onUpdate: (props) => {
                renderer?.updateProps(propsFor(props));
                position(props.clientRect?.());
              },
              onKeyDown: (props) => {
                if (props.event.key === "Escape") return true;
                return renderer?.ref?.onKeyDown(props) ?? false;
              },
              onExit: () => {
                renderer?.element.remove();
                renderer?.destroy();
                renderer = null;
              },
            };
          },
        }),
      ];
    },
  });
}
