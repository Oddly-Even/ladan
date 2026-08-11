"use client";

/**
 * "Avgränsa innehåll" — the grant's knowledge-tag slice picker. Toggleable
 * vocabulary chips (approved keys only) with a live reach preview: selecting
 * tags immediately shows "≈ N av M dokument matchar" over the grant's
 * collection scope, and a zero-match selection gets an explicit warning
 * instead of a silent empty service. No slice selected = the default state,
 * spelled out as "Hela innehållet" rather than left blank.
 */
import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Check, TriangleAlert } from "lucide-react";

import { cn } from "@/lib/utils";
import { Label } from "@/components/ui/label";
import { Link } from "@/i18n/navigation";
import { countTagSliceMatchesAction } from "@/app/actions/tags";

export type KnowledgeSliceOption = { key: string; label: string };

const PREVIEW_DEBOUNCE_MS = 350;

export function KnowledgeSliceField({
  options,
  selected,
  onChange,
  /** Count scope: the picked collection ids, or null = the whole deployment. */
  collectionIds,
  disabled = false,
  hideLabel = false,
  hideHint = false,
}: {
  options: KnowledgeSliceOption[];
  selected: Set<string>;
  onChange: (next: Set<string>) => void;
  collectionIds: string[] | null;
  disabled?: boolean;
  /** Suppress the field's own label — for hosts whose chrome already names it. */
  hideLabel?: boolean;
  /** Suppress the semantics hint — for hosts whose lede already explains it. */
  hideHint?: boolean;
}) {
  const t = useTranslations("ApiKeys.scope.knowledgeSlice");
  // The preview remembers which (keys, scope) it was computed FOR, so loading
  // is derived (preview stale ⇒ counting) instead of set synchronously in the
  // effect — no cascading-render setState.
  const [preview, setPreview] = useState<{
    forToken: string;
    matched: number;
    total: number;
  } | null>(null);

  const keys = [...selected].sort().join(",");
  const scopeKey = collectionIds === null ? "*" : [...collectionIds].sort().join(",");
  const token = `${keys}|${scopeKey}`;

  useEffect(() => {
    if (keys.length === 0) return;
    const chosen = keys.split(",").filter(Boolean);
    const scope = scopeKey === "*" ? null : scopeKey.split(",").filter(Boolean);
    const timer = setTimeout(() => {
      countTagSliceMatchesAction(chosen, scope)
        .then((r) => setPreview({ forToken: `${keys}|${scopeKey}`, ...r }))
        .catch(() => {});
    }, PREVIEW_DEBOUNCE_MS);
    return () => clearTimeout(timer);
    // keys/scopeKey are the serialized forms of the two set inputs.
  }, [keys, scopeKey]);

  const current = preview !== null && preview.forToken === token ? preview : null;
  const loading = selected.size > 0 && current === null;

  function toggle(key: string) {
    const next = new Set(selected);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    onChange(next);
  }

  const zeroMatch = !loading && current !== null && selected.size > 0 && current.matched === 0;

  return (
    <div className="grid gap-2">
      {hideLabel ? null : <Label>{t("label")}</Label>}
      {hideHint ? null : <p className="text-muted-foreground text-[11px]">{t("hint")}</p>}
      {options.length === 0 ? (
        <p className="text-muted-foreground text-xs">
          {t("noVocabulary")}{" "}
          <Link href="/tags" className="text-brand underline underline-offset-2">
            {t("noVocabularyLink")}
          </Link>
        </p>
      ) : (
        <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("label")}>
          {options.map((opt) => {
            const on = selected.has(opt.key);
            return (
              <button
                key={opt.key}
                type="button"
                disabled={disabled}
                onClick={() => toggle(opt.key)}
                aria-pressed={on}
                className={cn(
                  "inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors",
                  "focus-visible:ring-ring focus-visible:ring-2 focus-visible:ring-offset-1 focus-visible:outline-none",
                  on
                    ? "border-tag/40 bg-tag-muted text-tag"
                    : "border-border text-muted-foreground hover:border-border-strong hover:bg-surface-2",
                  disabled && "cursor-not-allowed opacity-60",
                )}
              >
                {on ? <Check className="size-3" aria-hidden /> : null}
                {opt.label}
              </button>
            );
          })}
        </div>
      )}
      {selected.size === 0 ? (
        <p className="text-muted-foreground text-xs">{t("everything")}</p>
      ) : zeroMatch ? (
        <p className="text-warning-strong flex items-center gap-1.5 text-xs">
          <TriangleAlert className="size-3.5 shrink-0" aria-hidden />
          {t("zeroMatch")}
        </p>
      ) : (
        <p className="text-muted-foreground text-xs" aria-live="polite">
          {loading || current === null
            ? t("counting")
            : t("matchCount", { matched: current.matched, total: current.total })}
        </p>
      )}
    </div>
  );
}
