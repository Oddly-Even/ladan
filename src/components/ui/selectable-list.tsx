"use client";

import { useMemo, useState } from "react";

import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

export type SelectableItem = {
  id: string;
  label: string;
  /** Secondary line — a slug (mono) or a short hint, per `monoSublabel`. */
  sublabel?: string;
  /** When true the row is shown but cannot be toggled (e.g. a cross-constraint option). */
  disabled?: boolean;
};

/**
 * Searchable, scrollable checkbox multi-select. Built to scale to hundreds of
 * rows (collections, MCP servers): a filter input appears once the list passes
 * `searchThreshold`, and the body is height-capped + scrollable so a long list
 * never blows out the dialog. The selection count is surfaced so the operator
 * can see how many are picked even when scrolled or filtered.
 */
export function SelectableList({
  items,
  selected,
  onToggle,
  searchPlaceholder,
  emptyText,
  noMatchText,
  countLabel,
  monoSublabel = true,
  searchThreshold = 8,
}: {
  items: SelectableItem[];
  selected: Set<string>;
  onToggle: (id: string) => void;
  searchPlaceholder: string;
  emptyText: string;
  /** Shown when a filter matches nothing (defaults to `emptyText`). */
  noMatchText?: string;
  /** Optional "{n} selected" line; receives the current selected count. */
  countLabel?: (count: number) => string;
  /** Render the sublabel as mono (slug) vs plain muted (hint). */
  monoSublabel?: boolean;
  /** Show the search box only once the list is at least this long. */
  searchThreshold?: number;
}) {
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const filtered = useMemo(() => {
    if (!needle) return items;
    return items.filter(
      (i) => i.label.toLowerCase().includes(needle) || i.sublabel?.toLowerCase().includes(needle),
    );
  }, [items, needle]);

  const selectedCount = items.reduce((n, i) => (selected.has(i.id) ? n + 1 : n), 0);
  const showSearch = items.length > searchThreshold;

  if (items.length === 0) {
    return (
      <p className="border-border-subtle text-muted-foreground rounded-md border border-dashed px-3 py-4 text-center text-[12px]">
        {emptyText}
      </p>
    );
  }

  return (
    <div className="grid gap-2">
      {showSearch ? (
        <div className="flex items-center gap-2">
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={searchPlaceholder}
            className="h-8"
          />
          {countLabel && selectedCount > 0 ? (
            <span className="text-muted-foreground shrink-0 font-mono text-[11px]">
              {countLabel(selectedCount)}
            </span>
          ) : null}
        </div>
      ) : null}
      <div className="border-border bg-surface-1 grid max-h-64 gap-1 overflow-y-auto rounded-md border p-1">
        {filtered.length === 0 ? (
          <p className="text-muted-foreground px-2 py-3 text-center text-[12px]">
            {noMatchText ?? emptyText}
          </p>
        ) : (
          filtered.map((item) => (
            <label
              key={item.id}
              className={cn(
                "hover:bg-surface-2 flex items-start gap-2 rounded-md px-2 py-1.5 text-sm transition-colors",
                item.disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer",
              )}
            >
              <Checkbox
                checked={selected.has(item.id)}
                onCheckedChange={() => !item.disabled && onToggle(item.id)}
                disabled={item.disabled}
                className="mt-0.5"
              />
              <div className="grid min-w-0 gap-0.5">
                <span className="truncate font-medium">{item.label}</span>
                {item.sublabel ? (
                  <span
                    className={cn(
                      "text-muted-foreground truncate text-[11px]",
                      monoSublabel ? "font-mono" : "leading-snug",
                    )}
                  >
                    {item.sublabel}
                  </span>
                ) : null}
              </div>
            </label>
          ))
        )}
      </div>
    </div>
  );
}
