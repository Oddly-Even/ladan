"use client";

/**
 * The service's avgränsning editor on the detail page — a collapsed-by-default
 * disclosure over the shared KnowledgeSliceField (a power feature, not part of
 * the everyday knowledge flow). An ACTIVE slice is never invisible though: the
 * collapsed trigger row carries the selected tag chips, and the card opens
 * expanded when a slice is set. Saves per toggle: the update command re-stamps
 * every live channel grant (`syncServiceChannels`), so what the card shows is
 * always what the channels enforce.
 */
import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { ChevronDown } from "lucide-react";
import { toast } from "sonner";

import { useRouter } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { updateServiceAction } from "@/app/actions/services";
import {
  KnowledgeSliceField,
  type KnowledgeSliceOption,
} from "@/app/[locale]/(app)/api-keys/_components/knowledge-slice-field";

/** Selected-tag chips shown in the collapsed trigger before "+N" takes over. */
const MAX_TRIGGER_CHIPS = 4;

export function ServiceKnowledgeSlice({
  slug,
  knowledgeTags,
  options,
  collectionIds,
  disabled = false,
}: {
  slug: string;
  knowledgeTags: string[] | null;
  options: KnowledgeSliceOption[];
  /** The declared collection ids — scopes the live match preview. */
  collectionIds: string[];
  disabled?: boolean;
}) {
  const t = useTranslations("Services.knowledgeSlice");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [slice, setSlice] = useState<Set<string>>(new Set(knowledgeTags ?? []));

  function updateSlice(next: Set<string>) {
    setSlice(next);
    startTransition(async () => {
      try {
        await updateServiceAction(slug, { knowledgeTags: next.size > 0 ? [...next] : null });
        router.refresh();
      } catch (error) {
        toast.error(error instanceof Error ? error.message : String(error));
      }
    });
  }

  const labelByKey = new Map(options.map((o) => [o.key, o.label]));
  const selectedChips = [...slice].sort().map((key) => ({
    key,
    label: labelByKey.get(key) ?? key,
  }));
  const shownChips = selectedChips.slice(0, MAX_TRIGGER_CHIPS);
  const overflow = selectedChips.length - shownChips.length;

  return (
    <Card padding="none" className="overflow-hidden">
      {/* An active slice opens expanded — a live restriction must stay visible. */}
      <Collapsible defaultOpen={(knowledgeTags?.length ?? 0) > 0}>
        <CollapsibleTrigger className="group hover:bg-surface-2/60 flex w-full flex-wrap items-center gap-2 px-5 py-3.5 text-left transition-colors">
          <ChevronDown
            className="text-muted-foreground size-3.5 shrink-0 transition-transform group-data-[panel-open]:rotate-180"
            aria-hidden
          />
          <span className="text-[14px] font-semibold">{t("title")}</span>
          {selectedChips.length === 0 ? (
            <span className="text-muted-foreground text-[12px]">{t("inactive")}</span>
          ) : (
            <span className="flex flex-wrap items-center gap-1.5">
              {shownChips.map(({ key, label }) => (
                <Badge
                  key={key}
                  variant="outline"
                  className="border-tag/25 bg-tag-muted text-tag font-mono text-[11px]"
                >
                  {label}
                </Badge>
              ))}
              {overflow > 0 ? (
                <Badge variant="neutral" className="font-mono text-[11px]">
                  +{overflow}
                </Badge>
              ) : null}
            </span>
          )}
        </CollapsibleTrigger>
        <CollapsibleContent className="overflow-hidden">
          <div className="border-border-subtle grid gap-3 border-t px-5 py-4">
            <p className="text-muted-foreground text-[12px] leading-relaxed">{t("lede")}</p>
            <KnowledgeSliceField
              options={options}
              selected={slice}
              onChange={updateSlice}
              collectionIds={collectionIds}
              disabled={disabled || pending}
              hideLabel
              hideHint
            />
          </div>
        </CollapsibleContent>
      </Collapsible>
    </Card>
  );
}
