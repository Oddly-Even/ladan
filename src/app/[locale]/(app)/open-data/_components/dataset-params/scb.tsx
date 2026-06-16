"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { X } from "lucide-react";

import { scbMunicipalitiesAction, scbTableSearchAction } from "@/app/actions/sources";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { InputGroup, InputGroupInput } from "@/components/ui/input-group";
import { Label } from "@/components/ui/label";
import { SelectableList } from "@/components/ui/selectable-list";
import { Skeleton } from "@/components/ui/skeleton";
import type { DatasetParamsProps } from "./types";

const MAX_TABLES = 8;
const SEARCH_DEBOUNCE_MS = 300;

type ScbTable = { id: string; label: string; firstPeriod: string; lastPeriod: string };

/**
 * SCB parameters: search-as-you-type table picker (the table universe is far
 * too large to preload — SelectableList's client-side filter doesn't fit, so
 * the result list is a hand-rolled checkbox list over server search results)
 * plus an optional kommun filter from SCB's own codelist.
 */
export function ScbParams({ open, onChange, initial }: DatasetParamsProps) {
  const t = useTranslations("OpenData.install.dataset");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<ScbTable[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [selectedTables, setSelectedTables] = useState<Map<string, string>>(new Map());
  const [municipalityOptions, setMunicipalityOptions] = useState<
    { id: string; title: string }[] | null
  >(null);
  const [municipalities, setMunicipalities] = useState<Set<string>>(new Set());
  const [error, setError] = useState(false);
  const searchSeq = useRef(0);
  const seeded = useRef(false);

  // Seed the edit selection on mount. Table labels come from search, so the
  // selected chips show the id until the operator re-searches — acceptable for
  // a pre-filled edit; the ids are the identity anyway.
  useEffect(() => {
    if (seeded.current || !initial) return;
    seeded.current = true;
    const tables = new Map((initial.tableIds ?? []).map((id) => [id, id] as const));
    const munis = new Set(initial.municipalityCodes ?? []);
    setSelectedTables(tables);
    setMunicipalities(munis);
    emit(tables, munis);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initial]);

  useEffect(() => {
    if (!open || municipalityOptions) return;
    let cancelled = false;
    scbMunicipalitiesAction()
      .then((res) => {
        if (!cancelled) setMunicipalityOptions(res.municipalities);
      })
      .catch(() => {
        if (!cancelled) setError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [open, municipalityOptions]);

  // Loading/cleared state flips in the input handler (sync setState in an
  // effect cascades renders); the effect only owns the debounce + fetch.
  function onQueryChange(value: string) {
    setQuery(value);
    if (value.trim().length === 0) {
      setResults(null);
      setSearching(false);
    } else {
      setSearching(true);
    }
  }

  // Debounced live search; a sequence counter drops stale responses.
  useEffect(() => {
    const q = query.trim();
    if (q.length === 0) return;
    const seq = ++searchSeq.current;
    const timer = setTimeout(() => {
      scbTableSearchAction(q)
        .then((res) => {
          if (searchSeq.current !== seq) return;
          setResults(res.tables);
          setSearching(false);
        })
        .catch(() => {
          if (searchSeq.current !== seq) return;
          setError(true);
          setSearching(false);
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query]);

  function emit(tables: Map<string, string>, munis: Set<string>) {
    onChange({
      complete: tables.size > 0,
      payload: {
        tableIds: [...tables.keys()],
        // Empty selection means "all values" — omit, never send [].
        ...(munis.size > 0 ? { municipalityCodes: [...munis] } : {}),
      },
    });
  }

  function toggleTable(table: ScbTable) {
    const next = new Map(selectedTables);
    if (next.has(table.id)) next.delete(table.id);
    else if (next.size < MAX_TABLES) next.set(table.id, table.label);
    setSelectedTables(next);
    emit(next, municipalities);
  }

  function removeTable(id: string) {
    const next = new Map(selectedTables);
    next.delete(id);
    setSelectedTables(next);
    emit(next, municipalities);
  }

  function toggleMunicipality(id: string) {
    const next = new Set(municipalities);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setMunicipalities(next);
    emit(selectedTables, next);
  }

  if (error) {
    return <p className="text-destructive text-sm">{t("optionsError")}</p>;
  }
  return (
    <>
      <div className="grid gap-2">
        <Label htmlFor="scbTableSearch">{t("scb.tablesLabel")}</Label>
        {selectedTables.size > 0 ? (
          <ul className="grid gap-1">
            {[...selectedTables].map(([id, label]) => (
              <li
                key={id}
                className="border-border-subtle flex items-center justify-between gap-2 rounded-md border px-2 py-1 text-sm"
              >
                <span className="min-w-0">
                  <span className="block truncate">{label}</span>
                  <span className="text-muted-foreground font-mono text-[11px]">{id}</span>
                </span>
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label={t("scb.removeTableAria", { name: label })}
                  onClick={() => removeTable(id)}
                >
                  <X className="size-3.5" strokeWidth={1.75} />
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
        <InputGroup>
          <InputGroupInput
            id="scbTableSearch"
            value={query}
            placeholder={t("scb.tablesSearchPlaceholder")}
            autoComplete="off"
            onChange={(e) => onQueryChange(e.target.value)}
          />
        </InputGroup>
        {searching ? (
          <p className="text-muted-foreground text-xs" role="status">
            {t("scb.searching")}
          </p>
        ) : results !== null ? (
          results.length === 0 ? (
            <p className="text-muted-foreground text-xs">{t("optionsNoMatch")}</p>
          ) : (
            <ul className="border-border-subtle grid max-h-56 content-start gap-0.5 overflow-y-auto rounded-md border p-1">
              {results.map((table) => {
                const checked = selectedTables.has(table.id);
                const atCap = !checked && selectedTables.size >= MAX_TABLES;
                return (
                  <li key={table.id}>
                    <label
                      className={`hover:bg-muted flex cursor-pointer items-start gap-2 rounded px-2 py-1.5 ${atCap ? "cursor-not-allowed opacity-50" : ""}`}
                    >
                      <Checkbox
                        checked={checked}
                        disabled={atCap}
                        onCheckedChange={() => toggleTable(table)}
                        className="mt-0.5"
                      />
                      <span className="min-w-0 text-sm">
                        <span className="block">{table.label}</span>
                        <span className="text-muted-foreground font-mono text-[11px]">
                          {table.id}
                          {table.firstPeriod && table.lastPeriod
                            ? ` · ${table.firstPeriod}–${table.lastPeriod}`
                            : ""}
                        </span>
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          )
        ) : null}
        <p className="text-muted-foreground text-xs">{t("scb.tablesHint", { max: MAX_TABLES })}</p>
      </div>
      <div className="grid gap-2">
        <Label>{t("scb.municipalitiesLabel")}</Label>
        {!municipalityOptions ? (
          <Skeleton className="h-9 w-full" />
        ) : (
          <SelectableList
            items={municipalityOptions.map((m) => ({ id: m.id, label: m.title, sublabel: m.id }))}
            selected={municipalities}
            onToggle={toggleMunicipality}
            searchPlaceholder={t("kolada.municipalitiesSearch")}
            emptyText={t("optionsEmpty")}
            noMatchText={t("optionsNoMatch")}
            countLabel={(count) => t("selectedCount", { count })}
          />
        )}
        <p className="text-muted-foreground text-xs">{t("scb.municipalitiesHint")}</p>
      </div>
    </>
  );
}
