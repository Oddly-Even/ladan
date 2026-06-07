"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2, Search, X } from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import type { ExpectedSource, PreviewHit } from "@/lib/eval/types";
import { previewEvalSearchAction } from "@/app/actions/evaluations";

/**
 * Interactive picker for a question's expected sources. The operator runs a
 * search across the set's embedding-model universe (lookup box defaults to the
 * question but is freely editable, so a source the test query itself misses can
 * still be surfaced and checked) and ticks the relevant hits. Selected sources
 * show as removable chips, so cross-query picks and edits stay visible. Selection
 * is stored as `ExpectedSource[]` ({id: matchId, label: title, url}); the caller
 * derives `expectedSourceIds` from the ids, and synthesis citation grounding
 * matches on `url`.
 */
export function ExpectedSourcePicker({
  setId,
  defaultQuery,
  value,
  onChange,
}: {
  setId: string;
  defaultQuery: string;
  value: ExpectedSource[];
  onChange: (next: ExpectedSource[]) => void;
}) {
  const t = useTranslations("Evaluations.detail.questions.picker");
  const [lookup, setLookup] = useState("");
  const [touched, setTouched] = useState(false);
  const [results, setResults] = useState<PreviewHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [searched, setSearched] = useState(false);

  // Mirror the question field live until the operator edits the lookup itself.
  const effectiveLookup = touched ? lookup : defaultQuery;
  const selectedIds = new Set(value.map((v) => v.id));

  async function runSearch() {
    const query = effectiveLookup.trim();
    if (!query) return;
    setSearching(true);
    try {
      const hits = await previewEvalSearchAction({ setId, query });
      setResults(hits);
      setSearched(true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("searchError"));
    } finally {
      setSearching(false);
    }
  }

  function toggle(hit: PreviewHit) {
    if (selectedIds.has(hit.matchId)) {
      onChange(value.filter((v) => v.id !== hit.matchId));
    } else {
      onChange([...value, { id: hit.matchId, label: hit.label, url: hit.url }]);
    }
  }

  function removeChip(id: string) {
    onChange(value.filter((v) => v.id !== id));
  }

  return (
    <div className="grid gap-2">
      <Label htmlFor="picker-lookup">{t("label")}</Label>

      {value.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {value.map((s) => (
            <Badge key={s.id} variant="soft" className="max-w-full gap-1 pr-1">
              <span className="min-w-0 truncate" title={s.url ?? s.label}>
                {s.label || s.id}
              </span>
              <button
                type="button"
                onClick={() => removeChip(s.id)}
                className="hover:bg-foreground/10 rounded-sm p-0.5"
                aria-label={t("remove")}
              >
                <X className="size-3" />
              </button>
            </Badge>
          ))}
        </div>
      ) : null}

      <div className="flex gap-2">
        <Input
          id="picker-lookup"
          value={effectiveLookup}
          placeholder={t("lookupPlaceholder")}
          onChange={(e) => {
            setTouched(true);
            setLookup(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void runSearch();
            }
          }}
        />
        <Button
          type="button"
          variant="secondary"
          onClick={() => void runSearch()}
          disabled={searching || !effectiveLookup.trim()}
        >
          {searching ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <Search className="size-3.5" />
          )}
          {t("search")}
        </Button>
      </div>

      <div className="border-border grid max-h-72 content-start gap-1 overflow-y-auto rounded-md border p-1">
        {results.length === 0 ? (
          <p className="text-muted-foreground px-2 py-6 text-center text-xs">
            {searched ? t("noResults") : t("runHint")}
          </p>
        ) : (
          results.map((hit) => {
            const checked = selectedIds.has(hit.matchId);
            return (
              <label
                key={hit.matchId}
                className={cn(
                  "hover:bg-surface-2 grid cursor-pointer grid-cols-[auto_1fr] gap-2 rounded-md px-2 py-1.5",
                  checked && "bg-surface-2",
                )}
              >
                <Checkbox
                  checked={checked}
                  onCheckedChange={() => toggle(hit)}
                  className="mt-0.5"
                />
                <div className="grid min-w-0 gap-1">
                  <div className="flex min-w-0 items-center gap-2">
                    <Badge variant="soft" className="font-mono text-[10px]">
                      {hit.score.toFixed(2)}
                    </Badge>
                    <span className="min-w-0 truncate text-[13px] font-medium">{hit.label}</span>
                    {hit.locator ? (
                      <Badge variant="outline" className="font-mono text-[10px]">
                        {hit.locator}
                      </Badge>
                    ) : null}
                  </div>
                  <p className="text-muted-foreground line-clamp-2 text-[11px] [overflow-wrap:anywhere]">
                    {hit.snippet}
                  </p>
                </div>
              </label>
            );
          })
        )}
      </div>

      <p className="text-muted-foreground text-[11px]">
        {t("selectedCount", { count: value.length })}
      </p>
    </div>
  );
}
