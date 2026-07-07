"use client";

import { useMemo, useState } from "react";

import { Search, TriangleAlert } from "lucide-react";

import { Badge } from "@/components/ui/badge";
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
  /** Optional pill rendered after the label — flags a row trait (e.g. "Dataset"). */
  badge?: string;
  /**
   * Optional warning line rendered under the row (below the sublabel) in the
   * warning token, with a triangle icon — for a selected option that can't take
   * effect (e.g. a capability no reachable endpoint exposes a tool for). Kept
   * separate from `sublabel` so the neutral hint survives alongside it.
   */
  warning?: string;
  /** Render nested within its cluster (a dependent option). */
  indent?: boolean;
  /**
   * Opaque cluster key. Contiguous items sharing a key render inside one
   * bordered box — used to show that a dependent option belongs to the whole
   * cluster of options that can unlock it, not to the row directly above.
   */
  group?: string;
};

/** Split an ordered item list into contiguous runs sharing a `group` key. */
function chunkByGroup(
  items: SelectableItem[],
): { group: string | undefined; items: SelectableItem[] }[] {
  const runs: { group: string | undefined; items: SelectableItem[] }[] = [];
  for (const item of items) {
    const last = runs[runs.length - 1];
    if (last && last.group === item.group) last.items.push(item);
    else runs.push({ group: item.group, items: [item] });
  }
  return runs;
}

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

  const row = (item: SelectableItem) => (
    <label
      key={item.id}
      className={cn(
        "hover:bg-surface-2 flex items-start gap-2 rounded-md px-2 py-1.5 text-sm transition-colors",
        item.disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer",
        item.indent && "border-border/70 mt-0.5 rounded-t-none border-t border-dashed pt-2 pl-8",
      )}
    >
      <Checkbox
        checked={selected.has(item.id)}
        onCheckedChange={() => !item.disabled && onToggle(item.id)}
        disabled={item.disabled}
        className="mt-0.5"
      />
      <div className="grid min-w-0 gap-0.5">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate font-medium">{item.label}</span>
          {item.badge ? (
            <Badge variant="secondary" className="shrink-0 px-1.5 py-0 text-[10px]">
              {item.badge}
            </Badge>
          ) : null}
        </span>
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
        {item.warning ? (
          <span className="text-warning flex items-start gap-1 text-[11px] leading-snug">
            <TriangleAlert className="mt-0.5 size-3 shrink-0" aria-hidden />
            <span>{item.warning}</span>
          </span>
        ) : null}
      </div>
    </label>
  );

  return (
    <div className="grid gap-2">
      {showSearch ? (
        <div className="flex items-center gap-2">
          {/* Search tier (the ladan-design skill `.search`): bordered box + 15px magnifier +
              13.5px input, NOT the 44px form-field tier — a picker filter is a
              search, not a field. Mirrors the toolbar search in list-filter-controls. */}
          <div className="border-border bg-card focus-within:border-brand focus-within:ring-brand-ring flex flex-1 items-center gap-[9px] rounded-lg border px-[13px] py-[9px] transition-colors focus-within:ring-[3px]">
            <Search className="text-muted-foreground pointer-events-none size-[15px] shrink-0" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={searchPlaceholder}
              className="text-foreground placeholder:text-faint h-auto border-0 bg-transparent p-0 text-[13.5px] shadow-none focus-visible:border-0 focus-visible:ring-0"
            />
          </div>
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
          chunkByGroup(filtered).map((run) =>
            run.group ? (
              <div
                key={`group-${run.group}-${run.items[0]!.id}`}
                className="border-border/70 grid gap-1 rounded-md border border-dashed p-1"
              >
                {run.items.map(row)}
              </div>
            ) : (
              run.items.map(row)
            ),
          )
        )}
      </div>
    </div>
  );
}
