"use client";

import { useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { CirclePlus, Search, X } from "lucide-react";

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
import { Separator } from "@/components/ui/separator";

export type ListFilterOption = {
  value: string;
  label: string;
};

export type ListSelectFilter = {
  name: string;
  label: string;
  value: string;
  options: ListFilterOption[];
};

export function ListFilterControls({
  query,
  searchLabel,
  searchPlaceholder,
  resetLabel,
  emptyLabel,
  facetSearchPlaceholder,
  resultSummary,
  filters,
}: {
  query: string;
  searchLabel: string;
  searchPlaceholder: string;
  resetLabel: string;
  emptyLabel: string;
  facetSearchPlaceholder: string;
  resultSummary: string;
  filters: ListSelectFilter[];
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const initialValues = useMemo(
    () => Object.fromEntries(filters.map((filter) => [filter.name, filter.value])),
    [filters],
  );
  const [draftQuery, setDraftQuery] = useState(query);
  const [values, setValues] = useState<Record<string, string>>(initialValues);

  function apply(nextQuery: string, nextValues: Record<string, string>) {
    const params = new URLSearchParams(searchParams.toString());
    params.delete("page");

    const trimmed = nextQuery.trim();
    if (trimmed) params.set("q", trimmed);
    else params.delete("q");

    for (const filter of filters) {
      const value = nextValues[filter.name] ?? "all";
      if (value === "all") params.delete(filter.name);
      else params.set(filter.name, value);
    }

    const queryString = params.toString();
    router.replace(queryString ? `${pathname}?${queryString}` : pathname);
  }

  function onSelect(name: string, value: string) {
    const nextValues = { ...values, [name]: value };
    setValues(nextValues);
    apply(draftQuery, nextValues);
  }

  function onReset() {
    const resetValues = Object.fromEntries(filters.map((filter) => [filter.name, "all"]));
    setDraftQuery("");
    setValues(resetValues);
    router.replace(pathname);
  }

  const hasActiveFilters =
    draftQuery.trim() !== "" || filters.some((filter) => (values[filter.name] ?? "all") !== "all");

  return (
    <form
      className="border-border-subtle bg-card ring-foreground/5 mb-4 rounded-lg border p-2.5 ring-1"
      onSubmit={(event) => {
        event.preventDefault();
        apply(draftQuery, values);
      }}
    >
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full sm:w-64 md:w-72">
          <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
          <Input
            name="q"
            aria-label={searchLabel}
            value={draftQuery}
            onChange={(event) => setDraftQuery(event.currentTarget.value)}
            onBlur={() => apply(draftQuery, values)}
            placeholder={searchPlaceholder}
            className="pl-8"
          />
        </div>

        {filters.map((filter) => (
          <FacetFilter
            key={filter.name}
            filter={filter}
            value={values[filter.name] ?? "all"}
            onSelect={onSelect}
            searchPlaceholder={facetSearchPlaceholder}
            emptyLabel={emptyLabel}
          />
        ))}

        {hasActiveFilters ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onReset}
            className="shrink-0 border-dashed"
          >
            <X aria-hidden />
            {resetLabel}
          </Button>
        ) : null}
      </div>

      <p className="text-muted-foreground mt-2 text-[12px]">{resultSummary}</p>
    </form>
  );
}

function FacetFilter({
  filter,
  value,
  onSelect,
  searchPlaceholder,
  emptyLabel,
}: {
  filter: ListSelectFilter;
  value: string;
  onSelect: (name: string, value: string) => void;
  searchPlaceholder: string;
  emptyLabel: string;
}) {
  const [open, setOpen] = useState(false);
  const active = value !== "all";
  const selected = filter.options.find((option) => option.value === value);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button type="button" variant="outline" size="sm" className="border-dashed">
            <CirclePlus className="size-3.5 shrink-0" aria-hidden />
            <span className="shrink-0">{filter.label}</span>
            {active && selected ? (
              <>
                <Separator orientation="vertical" className="mx-0.5 h-3.5" />
                <Badge variant="soft" className="max-w-40">
                  <span className="min-w-0 truncate">{selected.label}</span>
                </Badge>
              </>
            ) : null}
          </Button>
        }
      />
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
                  data-checked={option.value === value}
                  onSelect={() => {
                    onSelect(filter.name, option.value);
                    setOpen(false);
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
