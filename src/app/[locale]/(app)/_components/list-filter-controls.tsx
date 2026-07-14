"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { ChevronDown, ListFilter, Loader2, Plus, Search, X } from "lucide-react";

import { cn } from "@/lib/utils";
import { usePathname, useRouter } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SortSelect } from "@/components/ui/sort-select";

export type ListFilterOption = {
  value: string;
  label: string;
};

/** Optional sort-by control rendered alongside the facet filters. */
export type ListSort = {
  /** Current `?sort=` value. */
  value: string;
  /** "Sort by" chrome label (already translated). */
  label: string;
  options: ListFilterOption[];
};

export type ListSelectFilter = {
  name: string;
  label: string;
  options: ListFilterOption[];
  /**
   * Multi-select facet: emits repeated `?name=a&name=b` params, toggles items
   * in place, and shows a count when more than one is picked. Single-select
   * (the default) keeps one value and the `{ value: "all" }` sentinel option.
   */
  multiple?: boolean;
  /** Current value for a single-select facet ("all" or a concrete value). */
  value?: string;
  /** Current selections for a multi-select facet (concrete values only). */
  values?: string[];
};

/** Normalize either facet shape to the concrete selected values ("all" → none). */
function selectionOf(filter: ListSelectFilter): string[] {
  if (filter.multiple) return filter.values ?? [];
  return filter.value && filter.value !== "all" ? [filter.value] : [];
}

export function ListFilterControls({
  query,
  searchLabel,
  searchPlaceholder,
  resetLabel,
  emptyLabel,
  facetSearchPlaceholder,
  resultSummary,
  filters,
  sort,
  groupBy,
}: {
  query: string;
  searchLabel: string;
  searchPlaceholder: string;
  resetLabel: string;
  emptyLabel: string;
  facetSearchPlaceholder: string;
  resultSummary: string;
  filters: ListSelectFilter[];
  sort?: ListSort;
  /** Optional "group by" control — a second select writing `?groupBy=`. */
  groupBy?: ListSort;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const tFilters = useTranslations("Filters");
  // `isPending` stays true while a `router.replace` navigation re-renders the
  // server, surfaced as a spinner so the (sometimes slow) round-trip reads as
  // working rather than broken.
  const [isPending, startTransition] = useTransition();
  const selections = Object.fromEntries(
    filters.map((filter) => [filter.name, selectionOf(filter)]),
  );
  const facetSignature = filters
    .map((filter) => `${filter.name}=${(selections[filter.name] ?? []).join(",")}`)
    .join("|");

  const [draftQuery, setDraftQuery] = useState(query);
  // Concrete selected values per facet; single-select facets hold 0 or 1.
  const [values, setValues] = useState<Record<string, string[]>>(selections);
  // The last `q` we pushed to the URL, to tell our own navigations apart from
  // external ones (back/forward, Reset) so a slow response can't overwrite
  // newer keystrokes.
  const lastPushedRef = useRef(query);

  // Resync facets to the URL when it changes from outside the controls. React's
  // render-phase "prop changed" pattern, not a `key` remount, which would
  // collapse an open facet popover and steal input focus on every refresh.
  const [appliedFacets, setAppliedFacets] = useState(facetSignature);
  if (facetSignature !== appliedFacets) {
    setAppliedFacets(facetSignature);
    setValues(selections);
  }

  function apply(nextQuery: string, nextValues: Record<string, string[]>) {
    const params = new URLSearchParams(searchParams.toString());
    params.delete("page");

    const trimmed = nextQuery.trim();
    if (trimmed) params.set("q", trimmed);
    else params.delete("q");

    for (const filter of filters) {
      params.delete(filter.name);
      for (const value of nextValues[filter.name] ?? []) params.append(filter.name, value);
    }

    lastPushedRef.current = trimmed;
    const queryString = params.toString();
    startTransition(() => router.replace(queryString ? `${pathname}?${queryString}` : pathname));
  }

  // Adopt the URL's query only for external changes (back/forward); if it
  // matches what we just pushed, leave the draft alone so a slow response can't
  // overwrite newer keystrokes. In an effect so the ref read stays out of render.
  useEffect(() => {
    if (query !== lastPushedRef.current) setDraftQuery(query);
    lastPushedRef.current = query;
  }, [query]);

  // Debounce live filtering as the user types. Skips when already in sync with
  // the URL or with a value we just pushed, so it never re-pushes or fights a
  // back-navigation. `applyRef` keeps the latest closure without re-arming the
  // timer every render.
  const applyRef = useRef(apply);
  useEffect(() => {
    applyRef.current = apply;
  });
  useEffect(() => {
    if (draftQuery.trim() === query.trim()) return;
    if (draftQuery.trim() === lastPushedRef.current) return;
    const id = setTimeout(() => {
      if (draftQuery.trim() === lastPushedRef.current) return;
      applyRef.current(draftQuery, values);
    }, 300);
    return () => clearTimeout(id);
  }, [draftQuery, query, values]);

  function onSelect(name: string, value: string) {
    const filter = filters.find((f) => f.name === name);
    const current = values[name] ?? [];
    // Multi: toggle in place. Single: "all" clears, anything else replaces.
    const next = filter?.multiple
      ? current.includes(value)
        ? current.filter((v) => v !== value)
        : [...current, value]
      : value === "all"
        ? []
        : [value];
    const nextValues = { ...values, [name]: next };
    setValues(nextValues);
    apply(draftQuery, nextValues);
  }

  // Clear a single facet from its chip's trailing ✕ (leaves the rest intact).
  function onClearFacet(name: string) {
    const nextValues = { ...values, [name]: [] };
    setValues(nextValues);
    apply(draftQuery, nextValues);
  }

  function applySort(value: string) {
    const params = new URLSearchParams(searchParams.toString());
    params.delete("page"); // re-sorting returns to page 1
    params.set("sort", value);
    startTransition(() => router.replace(`${pathname}?${params.toString()}`));
  }

  function applyGroupBy(value: string) {
    const params = new URLSearchParams(searchParams.toString());
    params.delete("page"); // re-grouping returns to page 1
    params.set("groupBy", value);
    startTransition(() => router.replace(`${pathname}?${params.toString()}`));
  }

  function onReset() {
    const resetValues = Object.fromEntries(filters.map((filter) => [filter.name, []]));
    setDraftQuery("");
    setValues(resetValues);
    // Reset clears only what the filterbar owns (search + facets + page). View
    // state — sort, grouping, tab params like ?kind= on /sources or ?type= on
    // /mcp-servers — is not the filterbar's to clear.
    lastPushedRef.current = "";
    const params = new URLSearchParams(searchParams.toString());
    params.delete("q");
    params.delete("page");
    for (const filter of filters) params.delete(filter.name);
    const queryString = params.toString();
    startTransition(() => router.replace(queryString ? `${pathname}?${queryString}` : pathname));
  }

  const isFacetActive = (filter: ListSelectFilter) => (values[filter.name] ?? []).length > 0;
  const activeFilterCount = filters.filter(isFacetActive).length;
  const hasActiveFilters = draftQuery.trim() !== "" || activeFilterCount > 0;

  // Park rarely-used facets behind a "More" chip once the bar gets crowded, so
  // the filterbar reads as a tidy row instead of a wall of chips. Active facets
  // are always promoted into view; inactive overflow ones go into the menu.
  const MAX_INLINE_FILTERS = 5;
  let visibleFilters = filters;
  let parkedFilters: ListSelectFilter[] = [];
  if (filters.length > MAX_INLINE_FILTERS) {
    const budget = MAX_INLINE_FILTERS - 1; // reserve one slot for the "More" chip
    const active = filters.filter(isFacetActive);
    const inactive = filters.filter((f) => !isFacetActive(f));
    const visibleInactive = inactive.slice(0, Math.max(0, budget - active.length));
    const keep = new Set([...active, ...visibleInactive].map((f) => f.name));
    visibleFilters = filters.filter((f) => keep.has(f.name));
    parkedFilters = filters.filter((f) => !keep.has(f.name));
  }

  // Reflect active-facet state in the count line, e.g. "7 åtkomster · 1 filter aktivt".
  const summaryWithFilters =
    activeFilterCount > 0
      ? `${resultSummary} · ${tFilters("activeCount", { count: activeFilterCount })}`
      : resultSummary;

  const showFilterbar = filters.length > 0 || hasActiveFilters;

  return (
    <form
      className="mb-[14px]"
      onSubmit={(event) => {
        event.preventDefault();
        apply(draftQuery, values);
      }}
    >
      {/* Bare flex toolbar per the ladan-design skill .toolbar — search + controls sit on the
          --canvas as their own bordered controls, not inside an enclosing card.
          Row 1 is the search + view controls (sort, group); the facet filters get
          their own wrapping row below so a large filter set never squeezes the
          search box or overflows the line. */}
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="border-border bg-card focus-within:border-brand focus-within:ring-brand-ring flex min-w-[220px] flex-[1_1_260px] items-center gap-[9px] rounded-lg border px-[13px] py-[9px] transition-colors focus-within:ring-[3px]">
          {isPending ? (
            <Loader2
              aria-hidden
              className="text-muted-foreground pointer-events-none size-[15px] shrink-0 animate-spin"
            />
          ) : (
            <Search className="text-muted-foreground pointer-events-none size-[15px] shrink-0" />
          )}
          <Input
            name="q"
            aria-label={searchLabel}
            aria-busy={isPending}
            value={draftQuery}
            onChange={(event) => setDraftQuery(event.currentTarget.value)}
            onBlur={() => apply(draftQuery, values)}
            placeholder={searchPlaceholder}
            className="text-foreground placeholder:text-faint h-auto border-0 bg-transparent p-0 text-[13.5px] focus-visible:border-0 focus-visible:ring-0 md:text-[13.5px]"
          />
        </div>

        {groupBy ? (
          <SortSelect
            value={groupBy.value}
            onValueChange={applyGroupBy}
            options={groupBy.options}
            label={groupBy.label}
            heading={groupBy.label}
          />
        ) : null}

        {sort ? (
          <SortSelect
            value={sort.value}
            onValueChange={applySort}
            options={sort.options}
            label={sort.label}
          />
        ) : null}
      </div>

      {showFilterbar ? (
        <div className="mt-[12px] flex flex-wrap items-center gap-2">
          {filters.length > 0 ? (
            <>
              <span className="text-muted-foreground mr-0.5 inline-flex shrink-0 items-center gap-[7px] font-mono text-[10.5px] font-medium tracking-[0.07em] uppercase">
                <ListFilter aria-hidden className="size-3.5" />
                {tFilters("label")}
              </span>
              {visibleFilters.map((filter) => (
                <FacetFilter
                  key={filter.name}
                  filter={filter}
                  selected={values[filter.name] ?? []}
                  onSelect={onSelect}
                  onClear={onClearFacet}
                  clearLabel={tFilters("clearOne", { label: filter.label })}
                  searchPlaceholder={facetSearchPlaceholder}
                  emptyLabel={emptyLabel}
                />
              ))}
              {parkedFilters.length > 0 ? (
                <MoreFilters
                  filters={parkedFilters}
                  values={values}
                  onSelect={onSelect}
                  label={tFilters("more")}
                  searchPlaceholder={facetSearchPlaceholder}
                  emptyLabel={emptyLabel}
                />
              ) : null}
            </>
          ) : null}

          {hasActiveFilters ? (
            <button
              type="button"
              onClick={onReset}
              className="text-muted-foreground hover:text-foreground focus-visible:ring-brand-ring ml-0.5 shrink-0 rounded-sm text-[13px] underline-offset-2 transition-colors hover:underline focus-visible:ring-[3px] focus-visible:outline-none"
            >
              {resetLabel || tFilters("clearAll")}
            </button>
          ) : null}
        </div>
      ) : null}

      <p className="text-muted-foreground mt-[14px] font-mono text-[12px]">{summaryWithFilters}</p>
    </form>
  );
}

export function FacetFilter({
  filter,
  selected,
  onSelect,
  onClear,
  clearLabel,
  searchPlaceholder,
  emptyLabel,
}: {
  filter: ListSelectFilter;
  selected: string[];
  onSelect: (name: string, value: string) => void;
  onClear: (name: string) => void;
  /** aria-label for the trailing ✕ (already interpolated with the facet label). */
  clearLabel: string;
  searchPlaceholder: string;
  emptyLabel: string;
}) {
  const [open, setOpen] = useState(false);
  const selectedSet = new Set(selected);
  const selectedOptions = filter.options.filter((option) => selectedSet.has(option.value));
  // Single-select still checks the "all" sentinel row when nothing concrete is picked.
  const singleValue = selected[0] ?? "all";
  const isActive = selectedOptions.length > 0;
  // One value reads in full; several collapse to a count so the chip stays compact.
  const displayValue =
    selectedOptions.length === 1
      ? (selectedOptions[0]?.label ?? "")
      : String(selectedOptions.length);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      {/* The chip is the bordered wrapper; the trigger and the clear-✕ are
          siblings inside it so clicking ✕ never re-opens the popover. Rings are
          inset because the wrapper is overflow-hidden (a normal ring would clip). */}
      <div
        className={cn(
          "inline-flex h-auto items-center overflow-hidden rounded-lg border text-[13px] transition-colors",
          isActive
            ? "border-brand-ring bg-brand-muted text-brand-strong"
            : "border-border bg-card text-fg-2",
        )}
      >
        <PopoverTrigger
          render={
            <button
              type="button"
              className={cn(
                "focus-visible:ring-brand-ring flex items-center gap-[7px] py-[9px] font-normal transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-inset",
                isActive ? "hover:bg-brand-muted pr-2 pl-[13px]" : "hover:bg-surface-2 px-[13px]",
              )}
            >
              {isActive ? (
                <span className="max-w-[14rem] min-w-0 truncate">
                  {filter.label}: <b className="font-semibold">{displayValue}</b>
                </span>
              ) : (
                <span className="shrink-0">{filter.label}</span>
              )}
              <ChevronDown
                aria-hidden
                className={cn(
                  "size-3.5 shrink-0",
                  isActive ? "opacity-70" : "text-muted-foreground",
                )}
              />
            </button>
          }
        />
        {isActive ? (
          <button
            type="button"
            aria-label={clearLabel}
            onClick={() => onClear(filter.name)}
            className="border-brand-ring/50 hover:bg-brand-muted focus-visible:ring-brand-ring flex shrink-0 items-center self-stretch border-l px-2.5 transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-inset"
          >
            <X className="size-3" aria-hidden />
          </button>
        ) : null}
      </div>
      <PopoverContent align="start" className="w-56 p-0">
        <Command>
          <CommandInput placeholder={searchPlaceholder} />
          <CommandList>
            <CommandEmpty>{emptyLabel}</CommandEmpty>
            <CommandGroup>
              {filter.options.map((option) => (
                <CommandItem
                  key={option.value}
                  value={option.label}
                  data-checked={
                    filter.multiple ? selectedSet.has(option.value) : option.value === singleValue
                  }
                  onSelect={() => {
                    onSelect(filter.name, option.value);
                    // Multi-select stays open for rapid toggling; single-select closes.
                    if (!filter.multiple) setOpen(false);
                  }}
                >
                  {option.label}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/**
 * Overflow menu that parks the rarely-used facets behind a dashed "+ More" chip.
 * One popover holds every parked facet as its own labelled group, so the bar
 * stays a single tidy row no matter how many filters a list defines.
 */
export function MoreFilters({
  filters,
  values,
  onSelect,
  label,
  searchPlaceholder,
  emptyLabel,
}: {
  filters: ListSelectFilter[];
  values: Record<string, string[]>;
  onSelect: (name: string, value: string) => void;
  label: string;
  searchPlaceholder: string;
  emptyLabel: string;
}) {
  const [open, setOpen] = useState(false);
  const activeCount = filters.filter((f) => (values[f.name] ?? []).length > 0).length;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="outline"
            className="border-border-strong text-fg-2 h-auto gap-[7px] rounded-lg border-dashed px-[13px] py-[9px] text-[13px] font-normal"
          >
            <Plus className="text-muted-foreground size-3.5 shrink-0" aria-hidden />
            <span className="shrink-0">{label}</span>
            {activeCount > 0 ? <Badge variant="soft">{activeCount}</Badge> : null}
          </Button>
        }
      />
      <PopoverContent align="start" className="w-60 p-0">
        <Command>
          <CommandInput placeholder={searchPlaceholder} />
          <CommandList>
            <CommandEmpty>{emptyLabel}</CommandEmpty>
            {filters.map((filter) => {
              const selectedSet = new Set(values[filter.name] ?? []);
              const singleValue = (values[filter.name] ?? [])[0] ?? "all";
              return (
                <CommandGroup key={filter.name} heading={filter.label}>
                  {filter.options.map((option) => (
                    <CommandItem
                      // Prefix the search value with the facet so options stay
                      // distinct (and filterable) across groups.
                      key={option.value}
                      value={`${filter.label} ${option.label}`}
                      data-checked={
                        filter.multiple
                          ? selectedSet.has(option.value)
                          : option.value === singleValue
                      }
                      onSelect={() => onSelect(filter.name, option.value)}
                    >
                      {option.label}
                    </CommandItem>
                  ))}
                </CommandGroup>
              );
            })}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
