"use client";

/**
 * Bulk "Tag" picker for content lists (collections / crawls / sources), rendered
 * as the same sidebar as the per-resource editor so suggestions are visible.
 * Loads the approved vocabulary + content tags in use as one-click chips, plus a
 * freeform field. Picks ONE tag (applied to every selected row by the bulk
 * action's `run`). For the grant-tag namespace use `BulkTagPicker` instead.
 */
import { useEffect, useMemo, useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { Sparkles } from "lucide-react";
import { toast } from "sonner";

import { slugifyTagKey } from "@/app/[locale]/(app)/_components/bulk-tag-picker";
import { listContentTagOptionsAction, suggestResourceTagsAction } from "@/app/actions/tags";
import type { ResourceTagSuggestion, SuggestResourceTagsResult } from "@/lib/commands/tags";
import type { TaggableResourceType } from "@/lib/schemas/tag-vocabulary";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";

type Tag = { key: string; label: string };

export function BulkTagSidebar({
  open,
  count,
  existingTags,
  aiSuggest,
  onCancel,
  onPick,
}: {
  open: boolean;
  count: number;
  /** Content tags already in use on the listed rows. */
  existingTags: Tag[];
  /**
   * Enables "Suggest with AI" — set only when exactly one AI-capable source is
   * selected (per-resource suggestions can't fill one tag for a multi-row pick).
   */
  aiSuggest?: { type: TaggableResourceType; resourceId: string };
  onCancel: () => void;
  onPick: (target: string) => void;
}) {
  const t = useTranslations("BulkActions");
  const tTags = useTranslations("Tags");
  const [value, setValue] = useState("");
  const [vocab, setVocab] = useState<Tag[] | null>(null);
  const [suggested, setSuggested] = useState<ResourceTagSuggestion[]>([]);
  const [, startLoad] = useTransition();
  const [isSuggesting, startSuggest] = useTransition();

  useEffect(() => {
    if (!open || vocab !== null) return;
    startLoad(() => {
      listContentTagOptionsAction()
        .then(setVocab)
        .catch(() => setVocab([]));
    });
  }, [open, vocab]);

  const suggest = () => {
    if (!aiSuggest) return;
    startSuggest(async () => {
      try {
        const res = (await suggestResourceTagsAction({
          resourceType: aiSuggest.type,
          resourceIds: [aiSuggest.resourceId],
        })) as SuggestResourceTagsResult;
        if (!res.ok) {
          toast.error(
            res.reason === "no_vocabulary"
              ? tTags("errors.noVocabulary")
              : tTags("errors.noHelperModel"),
          );
          return;
        }
        const next = res.results[0]?.tags ?? [];
        setSuggested(next);
        if (next.length === 0) toast.info(tTags("editor.suggestNone"));
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      }
    });
  };

  // Approved vocabulary first, then in-use tags, deduped and filtered by input.
  const suggestions = useMemo(() => {
    const q = value.trim().toLowerCase();
    const byKey = new Map<string, Tag>();
    for (const o of vocab ?? []) byKey.set(o.key, o);
    for (const e of existingTags) if (!byKey.has(e.key)) byKey.set(e.key, e);
    return [...byKey.values()].filter(
      (o) => !q || o.label.toLowerCase().includes(q) || o.key.includes(q),
    );
  }, [vocab, existingTags, value]);

  const submit = () => {
    const label = value.trim();
    if (!label) return;
    onPick(JSON.stringify({ key: slugifyTagKey(label), label }));
  };

  return (
    <Sheet
      open={open}
      onOpenChange={(o) => {
        if (!o) onCancel();
      }}
    >
      <SheetContent className="w-full gap-0 overflow-y-auto sm:max-w-md">
        <SheetHeader>
          <SheetTitle>{t("tagPickerTitle", { count })}</SheetTitle>
          <SheetDescription>{t("tagPickerSidebarHint")}</SheetDescription>
        </SheetHeader>
        <div className="grid gap-4 px-4 pb-6">
          <div className="flex gap-2">
            <Input
              value={value}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  submit();
                }
              }}
              placeholder={t("tagPickerPlaceholder")}
              autoFocus
            />
            <Button
              type="button"
              className="h-(--control-h)"
              onClick={submit}
              disabled={!value.trim()}
            >
              {t("tagPickerConfirm")}
            </Button>
          </div>
          {suggestions.length > 0 ? (
            <div className="grid gap-2">
              <h3 className="text-muted-foreground text-[11px] tracking-wide uppercase">
                {t("tagSuggestions")}
              </h3>
              <div className="flex flex-wrap gap-1.5">
                {suggestions.map((tag) => (
                  <Button
                    key={tag.key}
                    type="button"
                    variant="outline"
                    size="sm"
                    className="rounded-full"
                    onClick={() => onPick(JSON.stringify(tag))}
                  >
                    {tag.label}
                  </Button>
                ))}
              </div>
            </div>
          ) : null}

          {aiSuggest ? (
            <div className="grid gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-muted-foreground w-fit px-1.5"
                onClick={suggest}
                disabled={isSuggesting}
              >
                <Sparkles className="size-3.5" aria-hidden />
                {isSuggesting ? tTags("editor.suggesting") : tTags("editor.suggest")}
              </Button>
              {suggested.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {suggested.map((s) => (
                    <Button
                      key={s.key}
                      type="button"
                      variant="outline"
                      size="sm"
                      className="rounded-full"
                      title={s.reason}
                      onClick={() => onPick(JSON.stringify({ key: s.key, label: s.label }))}
                    >
                      {s.label}
                      <span className="text-muted-foreground ml-1 text-[10px]">{s.confidence}</span>
                    </Button>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
        <SheetFooter className="bg-popover sticky bottom-0 flex-row items-center justify-end border-t">
          <Button variant="ghost" onClick={onCancel}>
            {t("cancel")}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
