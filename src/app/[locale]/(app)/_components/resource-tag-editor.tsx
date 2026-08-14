"use client";

/**
 * Per-resource content-tag editor — the "Add tags" sidebar, used on detail pages
 * and as a per-row action on list tables. Manual is the primary path: type a
 * freeform tag or click an existing one. AI "Suggest" is an optional feature
 * (collections + web crawl sources) that proposes approved-vocabulary tags to
 * add. Save writes the full set (replace-semantics), so removing a chip removes
 * the tag. Domain (ABAC) and system tags are never touched here.
 *
 * Quick-add options (approved vocabulary + content tags in use) are lazy-loaded
 * when the sheet first opens, so list rows don't have to thread them through.
 */
import { useMemo, useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { Plus, Sparkles, Tags, X } from "lucide-react";
import { toast } from "sonner";

import { useRouter } from "@/i18n/navigation";
import { slugifyTagKey } from "@/app/[locale]/(app)/_components/bulk-tag-picker";
import { setCollectionContentTagsAction } from "@/app/actions/collections";
import { setDataSourceContentTagsAction, setSourceContentTagsAction } from "@/app/actions/sources";
import { setServiceContentTagsAction } from "@/app/actions/services";
import { listContentTagOptionsAction, suggestResourceTagsAction } from "@/app/actions/tags";
import type { ResourceTagSuggestion, SuggestResourceTagsResult } from "@/lib/commands/tags";
import type { TaggableResourceType } from "@/lib/schemas/tag-vocabulary";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";

type Tag = { key: string; label: string };

/** What the editor saves to — the canonical entity for this resource. */
export type TagEditorTarget =
  | { kind: "collection"; slug: string }
  | { kind: "crawl_source"; id: string }
  | { kind: "data_source"; id: string }
  | { kind: "service"; slug: string };

export function ResourceTagEditor({
  target,
  aiSuggest,
  initialTags,
  compact = false,
}: {
  target: TagEditorTarget;
  /** Enables the AI "Suggest" feature (collections + crawl sources only). */
  aiSuggest?: { type: TaggableResourceType; resourceId: string };
  /** The resource's current user content tags. */
  initialTags: Tag[];
  /** Icon-only trigger for table rows. */
  compact?: boolean;
}) {
  const t = useTranslations("Tags");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [tags, setTags] = useState<Tag[]>(initialTags);
  const [options, setOptions] = useState<Tag[] | null>(null);
  const [input, setInput] = useState("");
  const [suggested, setSuggested] = useState<ResourceTagSuggestion[]>([]);
  const [isSuggesting, startSuggest] = useTransition();
  const [isSaving, startSave] = useTransition();

  const has = (key: string) => tags.some((x) => x.key === key);
  const add = (tag: Tag) => {
    if (!tag.key || has(tag.key)) return;
    setTags((prev) => [...prev, tag]);
  };
  const remove = (key: string) => setTags((prev) => prev.filter((x) => x.key !== key));
  const addTyped = () => {
    const label = input.trim();
    if (!label) return;
    add({ key: slugifyTagKey(label), label });
    setInput("");
  };

  // Quick-add: lazy-loaded vocabulary + in-use options, minus what's already
  // added, filtered by the input text. AI suggestions render in their own group
  // (below) so they stay visible instead of disappearing into this list.
  const quickAdd = useMemo(() => {
    const q = input.trim().toLowerCase();
    const seen = new Set(tags.map((x) => x.key));
    return (options ?? [])
      .filter((o) => !seen.has(o.key))
      .filter((o) => !q || o.label.toLowerCase().includes(q) || o.key.includes(q));
  }, [options, tags, input]);

  // AI suggestions not already added — shown as a distinct group so the operator
  // sees what the model proposed even when those tags exist in the vocabulary.
  const suggestedToAdd = useMemo(
    () => suggested.filter((s) => !tags.some((x) => x.key === s.key)),
    [suggested, tags],
  );

  const onOpenChange = (o: boolean) => {
    setOpen(o);
    if (o) {
      setTags(initialTags);
      setSuggested([]);
      setInput("");
      if (options === null) {
        listContentTagOptionsAction()
          .then(setOptions)
          .catch(() => setOptions([]));
      }
    }
  };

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
            res.reason === "no_vocabulary" ? t("errors.noVocabulary") : t("errors.noHelperModel"),
          );
          return;
        }
        const next = res.results[0]?.tags ?? [];
        setSuggested(next);
        if (next.length === 0) toast.info(t("editor.suggestNone"));
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      }
    });
  };

  const save = () => {
    startSave(async () => {
      try {
        if (target.kind === "collection") await setCollectionContentTagsAction(target.slug, tags);
        else if (target.kind === "crawl_source") await setSourceContentTagsAction(target.id, tags);
        else if (target.kind === "service") await setServiceContentTagsAction(target.slug, tags);
        else await setDataSourceContentTagsAction(target.id, tags);
        toast.success(t("editor.saved"));
        setOpen(false);
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      }
    });
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetTrigger
        render={
          compact ? (
            <Button
              variant="ghost"
              size="icon"
              className="size-7"
              aria-label={t("editor.addAction")}
            >
              <Tags className="size-4" aria-hidden />
            </Button>
          ) : (
            <Button variant="outline" size="sm">
              <Plus className="size-3.5" aria-hidden />
              {t("editor.addAction")}
            </Button>
          )
        }
      />
      <SheetContent className="w-full gap-0 overflow-y-auto sm:max-w-md">
        <SheetHeader>
          <SheetTitle>{t("editor.title")}</SheetTitle>
          <SheetDescription>{t("editor.description")}</SheetDescription>
        </SheetHeader>

        <div className="grid gap-5 px-4 pb-6">
          <section className="grid gap-2">
            <h3 className="text-muted-foreground text-[11px] tracking-wide uppercase">
              {t("editor.current")}
            </h3>
            {tags.length === 0 ? (
              <p className="text-muted-foreground text-[12px]">{t("editor.empty")}</p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {tags.map((tag) => (
                  <Badge key={tag.key} variant="tag" className="gap-1">
                    {tag.label}
                    <button
                      type="button"
                      aria-label={t("editor.remove", { label: tag.label })}
                      onClick={() => remove(tag.key)}
                      className="hover:text-foreground -mr-0.5 ml-0.5 rounded-sm opacity-70 transition-opacity hover:opacity-100"
                    >
                      <X className="size-3" aria-hidden />
                    </button>
                  </Badge>
                ))}
              </div>
            )}
          </section>

          <section className="grid gap-2">
            <h3 className="text-muted-foreground text-[11px] tracking-wide uppercase">
              {t("editor.addHeading")}
            </h3>
            <div className="flex gap-2">
              <Input
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addTyped();
                  }
                }}
                placeholder={t("editor.addPlaceholder")}
              />
              <Button
                type="button"
                variant="outline"
                className="h-(--control-h)"
                onClick={addTyped}
                disabled={!input.trim()}
              >
                {t("editor.add")}
              </Button>
            </div>
            {quickAdd.length > 0 ? (
              <div className="flex flex-wrap gap-1.5 pt-0.5">
                {quickAdd.map((o) => (
                  <Button
                    key={o.key}
                    type="button"
                    variant="outline"
                    size="sm"
                    className="rounded-full"
                    onClick={() => add(o)}
                  >
                    <Plus className="size-3" aria-hidden />
                    {o.label}
                  </Button>
                ))}
              </div>
            ) : null}
          </section>

          {aiSuggest ? (
            <section className="grid gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-muted-foreground w-fit px-1.5"
                onClick={suggest}
                disabled={isSuggesting}
              >
                <Sparkles className="size-3.5" aria-hidden />
                {isSuggesting ? t("editor.suggesting") : t("editor.suggest")}
              </Button>
              {suggestedToAdd.length > 0 ? (
                <>
                  <p className="text-muted-foreground text-[11px]">{t("editor.suggestHint")}</p>
                  <div className="flex flex-wrap gap-1.5">
                    {suggestedToAdd.map((s) => (
                      <Button
                        key={s.key}
                        type="button"
                        variant="outline"
                        size="sm"
                        className="rounded-full"
                        title={s.reason}
                        onClick={() => add({ key: s.key, label: s.label })}
                      >
                        <Plus className="size-3" aria-hidden />
                        {s.label}
                        <span className="text-muted-foreground ml-1 text-[10px]">
                          {s.confidence}
                        </span>
                      </Button>
                    ))}
                  </div>
                </>
              ) : suggested.length > 0 ? (
                <p className="text-muted-foreground text-[11px]">{t("editor.suggestAllAdded")}</p>
              ) : null}
            </section>
          ) : null}
        </div>

        <SheetFooter className="bg-popover sticky bottom-0 flex-row items-center gap-2 border-t">
          <span className="text-muted-foreground mr-auto text-[12px]">
            {t("editor.count", { count: tags.length })}
          </span>
          <Button onClick={save} disabled={isSaving}>
            {isSaving ? t("editor.saving") : t("editor.save")}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
