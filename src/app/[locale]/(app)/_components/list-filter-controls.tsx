"use client";

import { useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Search, X } from "lucide-react";

import { usePathname, useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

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
  submitLabel,
  resetLabel,
  resultSummary,
  filters,
}: {
  query: string;
  searchLabel: string;
  searchPlaceholder: string;
  submitLabel: string;
  resetLabel: string;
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

  function selectedLabel(filter: ListSelectFilter, value: unknown) {
    const selected = filter.options.find((option) => option.value === value);
    return selected?.label ?? String(value ?? "");
  }

  return (
    <form
      className="border-border-subtle bg-card ring-foreground/5 mb-4 grid gap-3 rounded-lg border p-3 ring-1"
      onSubmit={(event) => {
        event.preventDefault();
        apply(draftQuery, values);
      }}
    >
      <div className="grid gap-3 lg:grid-cols-[minmax(14rem,1fr)_auto] lg:items-end">
        <label className="grid gap-1.5">
          <span className="text-muted-foreground text-[11px] tracking-wide uppercase">
            {searchLabel}
          </span>
          <div className="relative">
            <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
            <Input
              name="q"
              value={draftQuery}
              onChange={(event) => setDraftQuery(event.currentTarget.value)}
              placeholder={searchPlaceholder}
              className="pl-8"
            />
          </div>
        </label>

        <div className="flex flex-wrap gap-2">
          {filters.map((filter) => (
            <label key={filter.name} className="grid min-w-0 gap-1.5">
              <span className="text-muted-foreground text-[11px] tracking-wide uppercase">
                {filter.label}
              </span>
              <Select
                value={values[filter.name] ?? "all"}
                onValueChange={(value) => {
                  if (value) onSelect(filter.name, value);
                }}
              >
                <SelectTrigger className="max-w-[min(18rem,calc(100vw-2rem))] min-w-36">
                  <SelectValue>{(value: unknown) => selectedLabel(filter, value)}</SelectValue>
                </SelectTrigger>
                <SelectContent align="start" className="max-w-[min(22rem,calc(100vw-2rem))]">
                  {filter.options.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </label>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-muted-foreground text-[12px]">{resultSummary}</span>
        <div className="flex items-center gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={onReset}>
            <X aria-hidden />
            {resetLabel}
          </Button>
          <Button type="submit" size="sm">
            {submitLabel}
          </Button>
        </div>
      </div>
    </form>
  );
}
