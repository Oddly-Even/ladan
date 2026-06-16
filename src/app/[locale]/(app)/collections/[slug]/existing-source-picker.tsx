"use client";

import { useEffect, useState, useTransition } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxTrigger,
  useComboboxAnchor,
} from "@/components/ui/combobox";
import { linkExistingSourceAction, listLinkableSourcesAction } from "@/app/actions/sources";

type LinkableSource = Awaited<ReturnType<typeof listLinkableSourcesAction>>[number];

/**
 * "Befintlig källa" tab body inside NewSourceDialog: browse the web sources
 * already in the deployment (minus the ones already in this collection) and
 * link the chosen one. Renders the dialog's scrollable body + footer rows;
 * the parent supplies the header + tab strip.
 */
export function ExistingSourcePicker({
  collectionSlug,
  onLinked,
  onCancel,
}: {
  collectionSlug: string;
  onLinked: () => void;
  onCancel: () => void;
}) {
  const t = useTranslations("Collections.sources.existing");
  const tCommon = useTranslations("Common");
  const router = useRouter();
  const anchorRef = useComboboxAnchor();
  const [sources, setSources] = useState<LinkableSource[] | null>(null);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<LinkableSource | null>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    let active = true;
    listLinkableSourcesAction(collectionSlug)
      .then((rows) => active && setSources(rows))
      .catch(() => active && setSources([]));
    return () => {
      active = false;
    };
  }, [collectionSlug]);

  function onSubmit() {
    if (!selected) return;
    startTransition(async () => {
      try {
        await linkExistingSourceAction(collectionSlug, { crawlSourceId: selected.id });
        toast.success(t("toastSuccess"));
        onLinked();
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("toastError"));
      }
    });
  }

  const loading = sources === null;
  const noneAvailable = sources !== null && sources.length === 0;

  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5 md:px-7 md:py-6">
        {loading ? (
          <div className="text-muted-foreground flex items-center gap-2 py-8 text-sm">
            <Loader2 className="size-4 animate-spin" />
            {t("loading")}
          </div>
        ) : noneAvailable ? (
          <p className="text-muted-foreground py-8 text-sm">{t("noneAvailable")}</p>
        ) : (
          <div className="grid gap-2">
            <Combobox
              items={sources ?? []}
              value={selected}
              inputValue={query}
              onValueChange={(v) => setSelected((v ?? null) as LinkableSource | null)}
              onInputValueChange={setQuery}
              itemToStringLabel={(s) => (s as LinkableSource).url}
              itemToStringValue={(s) => (s as LinkableSource).url}
              isItemEqualToValue={(a, b) => (a as LinkableSource).id === (b as LinkableSource).id}
            >
              <div ref={anchorRef} className="w-full min-w-0">
                <ComboboxTrigger
                  render={
                    <Button
                      type="button"
                      variant="outline"
                      size="lg"
                      className="h-auto min-h-(--control-h) w-full justify-between gap-2 px-3 py-2 text-left font-normal"
                    />
                  }
                >
                  <span className="flex min-w-0 flex-1 items-center gap-2">
                    {selected ? (
                      <span className="truncate font-mono text-sm">{selected.url}</span>
                    ) : (
                      <span className="text-muted-foreground truncate">
                        {t("pickerPlaceholder")}
                      </span>
                    )}
                  </span>
                </ComboboxTrigger>
              </div>
              <ComboboxContent
                anchor={anchorRef}
                className="w-(--anchor-width) min-w-(--anchor-width)"
              >
                <ComboboxInput
                  placeholder={t("pickerPlaceholder")}
                  autoComplete="off"
                  showTrigger={false}
                  showClear
                />
                <ComboboxEmpty className="px-3 py-2 text-xs">{t("noMatches")}</ComboboxEmpty>
                <ComboboxList>
                  {(item: unknown) => {
                    const s = item as LinkableSource;
                    return (
                      <ComboboxItem
                        key={s.id}
                        value={s}
                        className="flex-col items-start py-2 pr-8 pl-2"
                      >
                        <span className="truncate font-mono text-sm">{s.url}</span>
                        {s.collections.length > 0 ? (
                          <span className="text-muted-foreground text-xs">
                            {t("inCollections", { count: s.collections.length })}
                          </span>
                        ) : null}
                      </ComboboxItem>
                    );
                  }}
                </ComboboxList>
              </ComboboxContent>
            </Combobox>
          </div>
        )}
      </div>
      <div className="bg-muted/50 border-border flex flex-col-reverse gap-2 border-t p-4 sm:flex-row sm:justify-between">
        <Button type="button" variant="ghost" onClick={onCancel}>
          {tCommon("cancel")}
        </Button>
        <Button type="button" onClick={onSubmit} disabled={pending || !selected}>
          {pending ? t("submitting") : t("submit")}
        </Button>
      </div>
    </>
  );
}
