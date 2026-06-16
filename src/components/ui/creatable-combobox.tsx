"use client";

import { useMemo, useState } from "react";
import { Autocomplete as ACPrimitive } from "@base-ui/react/autocomplete";

import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import {
  Combobox,
  comboboxItemClassName,
  ComboboxChip,
  ComboboxChips,
  ComboboxChipsInput,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  useComboboxAnchor,
} from "@/components/ui/combobox";

/**
 * Reusable "choose or create" fields on Base UI (the same headless library the
 * rest of the UI uses — no extra dependency). All dropdown behaviour (filtering,
 * keyboard nav + Enter-selects-highlighted, chip selection/removal, collision
 * handling) is Base UI's — not custom logic.
 *   - `Autocomplete` — single free-text field with a suggestion list. The typed
 *     text IS the value, so "creating" a new value is implicit; pick a
 *     suggestion to autofill. Built on Base UI `Autocomplete`.
 *   - `TagCombobox`  — Base UI multi-select `Combobox` with chips. The inline
 *     "Create …" row is a real list item (folded into `items`) so Base UI
 *     highlights and Enter-selects it like any other row.
 */

export function Autocomplete({
  id,
  value,
  onChange,
  items,
  placeholder,
  ariaLabel,
  emptyText,
  maxLength,
  className,
}: {
  id?: string;
  value: string;
  onChange: (next: string) => void;
  items: string[];
  placeholder?: string;
  ariaLabel?: string;
  emptyText?: string;
  maxLength?: number;
  className?: string;
}) {
  return (
    <ACPrimitive.Root
      items={items}
      value={value}
      onValueChange={(v) => onChange(v)}
      autoHighlight
      openOnInputClick
    >
      <ACPrimitive.Input
        render={
          <Input
            id={id}
            placeholder={placeholder}
            aria-label={ariaLabel}
            maxLength={maxLength}
            autoComplete="off"
            className={cn(className)}
          />
        }
      />
      {/* Same Popup/List/Empty chrome as the Tags Combobox (Base UI Autocomplete
          shares those primitives), and the same item class — so both dropdowns
          are visually identical. Only the row is Autocomplete.Item, which fills
          the input on select. */}
      <ComboboxContent className="w-(--anchor-width) min-w-(--anchor-width)">
        {emptyText ? (
          <ComboboxEmpty className="px-3 py-2 text-xs">{emptyText}</ComboboxEmpty>
        ) : null}
        <ComboboxList>
          {(item: string) => (
            <ACPrimitive.Item key={item} value={item} className={comboboxItemClassName}>
              {item}
            </ACPrimitive.Item>
          )}
        </ComboboxList>
      </ComboboxContent>
    </ACPrimitive.Root>
  );
}

export function TagCombobox({
  value,
  onChange,
  suggestions,
  placeholder,
  createLabel,
  emptyText,
  maxTags = 50,
  maxLength = 60,
  className,
  chipClassName,
}: {
  value: string[];
  onChange: (next: string[]) => void;
  suggestions: string[];
  placeholder?: string;
  createLabel: (query: string) => string;
  emptyText: string;
  maxTags?: number;
  maxLength?: number;
  className?: string;
  /** Extra classes merged onto each selected chip (e.g. a brand-tinted pill). */
  chipClassName?: string;
}) {
  const anchorRef = useComboboxAnchor();
  const [query, setQuery] = useState("");
  const q = query.trim();
  const selectedLower = new Set(value.map((v) => v.toLowerCase()));
  const exists =
    q !== "" &&
    (selectedLower.has(q.toLowerCase()) ||
      suggestions.some((s) => s.toLowerCase() === q.toLowerCase()));
  const canCreate = q !== "" && !exists && value.length < maxTags;

  // String items so selection/value stay plain strings. The create candidate is
  // the query string appended LAST (so autoHighlight lands on the top real match
  // first); Base UI owns it as a real, keyboard-selectable list item.
  const items = useMemo(
    () =>
      canCreate
        ? [...suggestions.filter((s) => !selectedLower.has(s.toLowerCase())), q]
        : suggestions.filter((s) => !selectedLower.has(s.toLowerCase())),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [suggestions, q, canCreate, value.length],
  );

  return (
    <Combobox
      items={items}
      multiple
      autoHighlight
      openOnInputClick
      value={value}
      onValueChange={(next: string[]) => {
        onChange(next.slice(0, maxTags));
        setQuery("");
      }}
      inputValue={query}
      onInputValueChange={(v) => setQuery(v.slice(0, maxLength))}
    >
      {/* Anchor the popup to the whole chips box (not the tiny inner input) so
          the dropdown matches the field width. */}
      <div ref={anchorRef} className="w-full min-w-0">
        <ComboboxChips className={className}>
          {value.map((item) => (
            <ComboboxChip key={item} className={chipClassName}>
              {item}
            </ComboboxChip>
          ))}
          <ComboboxChipsInput placeholder={value.length === 0 ? placeholder : undefined} />
        </ComboboxChips>
      </div>
      <ComboboxContent anchor={anchorRef} className="w-(--anchor-width) min-w-(--anchor-width)">
        <ComboboxEmpty className="px-3 py-2 text-xs">{emptyText}</ComboboxEmpty>
        <ComboboxList>
          {(item: unknown) => {
            const s = item as string;
            const isCreate = canCreate && s === q;
            return (
              <ComboboxItem key={s} value={s}>
                {isCreate ? createLabel(s) : s}
              </ComboboxItem>
            );
          }}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}
