"use client";

import { useState } from "react";
import { Check, Loader2, Pencil, X } from "lucide-react";

import { Button } from "@/components/ui/button";

/**
 * Inline-editable title, rendered as a page-header `title`. Display mode shows
 * the name as a click-to-edit button with a faint pencil that brightens on
 * hover; edit mode swaps to an input sized to match the heading, saved on Enter
 * / the check, cancelled on Esc / the X. Lives in the header (not a card) so the
 * name reads as the page's identity rather than a form field.
 *
 * Transport-agnostic: the caller passes `onSave`, which performs the mutation
 * and owns the toast + refresh. A thrown `onSave` keeps the field in edit mode
 * (the caller has already surfaced the error) so the operator can retry or Esc.
 */
export function InlineEditableTitle({
  value,
  onSave,
  editLabel,
  saveLabel,
  cancelLabel,
  maxLength = 120,
  placeholder,
  compact = false,
}: {
  value: string;
  onSave: (next: string) => Promise<void>;
  editLabel: string;
  saveLabel: string;
  cancelLabel: string;
  maxLength?: number;
  placeholder?: string;
  /** Match a compact (~18px) heading row instead of the 22px page-header title. */
  compact?: boolean;
}) {
  const textClass = compact
    ? "text-[18px] leading-6 font-semibold tracking-[-0.015em]"
    : "text-[22px] leading-7 font-semibold tracking-[-0.015em]";
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const [saving, setSaving] = useState(false);

  function startEditing() {
    setDraft(value);
    setEditing(true);
  }

  async function save() {
    const next = draft.trim();
    if (!next || next === value) {
      setEditing(false);
      return;
    }
    setSaving(true);
    try {
      await onSave(next);
      setEditing(false);
    } catch {
      // onSave surfaced the error toast; stay in edit mode so the operator can retry.
    } finally {
      setSaving(false);
    }
  }

  if (!editing) {
    return (
      <button
        type="button"
        onClick={startEditing}
        aria-label={editLabel}
        className="group/title inline-flex max-w-full cursor-text items-center gap-2 text-left"
      >
        <span className="min-w-0 truncate" title={value}>
          {value}
        </span>
        <Pencil
          aria-hidden
          className="text-muted-foreground group-hover/title:text-foreground size-4 shrink-0 opacity-60 transition-opacity group-hover/title:opacity-100"
        />
      </button>
    );
  }

  return (
    <span className="inline-flex items-center gap-2">
      {/* Auto-sizing input: a hidden sizer span (same font + padding) measures
          the text so the field is exactly as wide as its content — no fixed box,
          no char-count over-allocation, cross-browser. The ring is a box-shadow,
          so highlighting edit mode adds no layout footprint and the title doesn't
          shift between view and edit. */}
      <span className="-mx-1 inline-grid items-center">
        <span
          aria-hidden
          className={`font-heading invisible col-start-1 row-start-1 px-1 whitespace-pre ${textClass}`}
        >
          {draft || placeholder || " "}
        </span>
        <input
          autoFocus
          value={draft}
          disabled={saving}
          maxLength={maxLength}
          placeholder={placeholder}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void save();
            } else if (e.key === "Escape") {
              e.preventDefault();
              setEditing(false);
            }
          }}
          className={`font-heading text-foreground ring-border focus-visible:ring-brand-ring col-start-1 row-start-1 w-full min-w-0 rounded-sm bg-transparent px-1 ring-1 outline-none focus-visible:ring-[3px] ${textClass}`}
        />
      </span>
      <Button
        type="button"
        size="icon-sm"
        onClick={() => void save()}
        disabled={saving || draft.trim() === "" || draft.trim() === value}
        aria-label={saveLabel}
        className="shrink-0"
      >
        {saving ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        onClick={() => setEditing(false)}
        disabled={saving}
        aria-label={cancelLabel}
        className="text-muted-foreground shrink-0"
      >
        <X className="size-4" />
      </Button>
    </span>
  );
}
