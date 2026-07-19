"use client";

/**
 * Source-type advisor dialog — the "Not sure which type?" affordance in the
 * add-source picker. The operator describes the knowledge they want to add, the
 * helper model ranks which of the four source types fits best, and picking a
 * recommendation hands back to the picker (via `onPick`) to open the matching
 * create flow. The advisor only suggests + routes; it never creates the source.
 *
 * Result UI mirrors the Insights `RemediationActions` shape: one recommended
 * primary + the rest as `eller` alternatives, with a rate-limited regenerate.
 */
import { useCallback, useEffect, useState, useTransition } from "react";
import { RefreshCw, Sparkles } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { suggestSourceTypeAction } from "@/app/actions/source-type-advisor";
import type { SourceType } from "@/lib/schemas/source-type-advisor";
import type { SuggestSourceTypeResult } from "@/lib/commands/source-type-advisor";

const REGEN_COOLDOWN_MS = 60_000;
const MIN_LENGTH = 10;

/** Map the routing literal to its i18n key segment (no hyphen). */
const TYPE_KEY: Record<SourceType, "curated" | "web" | "push" | "openData"> = {
  curated: "curated",
  web: "web",
  push: "push",
  "open-data": "openData",
};

export function SourceTypeAdvisor({
  open,
  onOpenChange,
  onPick,
  excludeTypes,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Route into the chosen source type's existing create flow. */
  onPick: (sourceType: SourceType) => void;
  /** Types unavailable on this instance — never recommended. */
  excludeTypes?: ReadonlyArray<SourceType>;
}) {
  const t = useTranslations("Sources.advisor");
  const [description, setDescription] = useState("");
  const [result, setResult] = useState<SuggestSourceTypeResult | null>(null);
  const [isSuggesting, startSuggest] = useTransition();
  const [cooldownUntil, setCooldownUntil] = useState(0);
  const [now, setNow] = useState(() => Date.now());

  // Tick once a second only while cooling down, so the rate hint clears itself.
  useEffect(() => {
    if (now >= cooldownUntil) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [now, cooldownUntil]);

  const cooling = now < cooldownUntil;
  const tooShort = description.trim().length < MIN_LENGTH;

  const suggest = useCallback(() => {
    if (description.trim().length < MIN_LENGTH || Date.now() < cooldownUntil) return;
    startSuggest(async () => {
      try {
        const res = (await suggestSourceTypeAction({ description })) as SuggestSourceTypeResult;
        // Keep the previous suggestion on a soft failure; only swap on success.
        setResult(res);
        setCooldownUntil(Date.now() + REGEN_COOLDOWN_MS);
        setNow(Date.now());
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      }
    });
  }, [description, cooldownUntil]);

  // Reset the conversation whenever the dialog closes so a later open starts clean.
  const handleOpenChange = useCallback(
    (next: boolean) => {
      onOpenChange(next);
      if (!next) {
        setDescription("");
        setResult(null);
        setCooldownUntil(0);
      }
    },
    [onOpenChange],
  );

  const pick = useCallback(
    (sourceType: SourceType) => {
      handleOpenChange(false);
      onPick(sourceType);
    },
    [handleOpenChange, onPick],
  );

  const recommendations = (result?.ok ? result.recommendations : []).filter(
    (r) => !excludeTypes?.includes(r.sourceType),
  );
  const [recommended, ...alternatives] = recommendations;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>

        <div className="grid gap-3">
          <div className="grid gap-1.5">
            <label htmlFor="advisor-input" className="text-sm font-medium">
              {t("inputLabel")}
            </label>
            <Textarea
              id="advisor-input"
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t("inputPlaceholder")}
            />
          </div>

          <div className="flex items-center gap-2">
            <Button type="button" disabled={isSuggesting || cooling || tooShort} onClick={suggest}>
              {result ? (
                <RefreshCw className={cn("size-3.5", isSuggesting && "animate-spin")} aria-hidden />
              ) : (
                <Sparkles className={cn("size-3.5", isSuggesting && "animate-spin")} aria-hidden />
              )}
              {isSuggesting ? t("suggesting") : result ? t("regenerate") : t("submit")}
            </Button>
            {cooling ? (
              <span className="text-muted-foreground/70 font-mono text-[11px]">
                {t("rateHint")}
              </span>
            ) : null}
          </div>

          {recommended ? (
            <div className="border-brand-ring bg-brand-muted/40 grid gap-2.5 rounded-xl border p-3">
              <div className="grid gap-1.5">
                <span className="text-brand-strong text-[10px] font-medium tracking-wide uppercase">
                  {t("recommended")}
                </span>
                <Button
                  size="sm"
                  className="justify-self-start"
                  onClick={() => pick(recommended.sourceType)}
                >
                  <Sparkles className="size-3.5" aria-hidden />
                  <span className="truncate">
                    {t(`sourceType.${TYPE_KEY[recommended.sourceType]}`)}
                  </span>
                </Button>
                <p className="text-fg-2 text-[13px] leading-[1.5]">{recommended.reason}</p>
              </div>

              {alternatives.length > 0 ? (
                <div className="border-brand-ring/60 flex flex-wrap items-center gap-1.5 border-t pt-2.5">
                  <span className="text-muted-foreground text-[12px]">{t("or")}</span>
                  {alternatives.map((a) => (
                    <Button
                      key={a.sourceType}
                      variant="outline"
                      size="sm"
                      className="rounded-full"
                      title={a.reason}
                      onClick={() => pick(a.sourceType)}
                    >
                      <span className="truncate">{t(`sourceType.${TYPE_KEY[a.sourceType]}`)}</span>
                    </Button>
                  ))}
                </div>
              ) : null}
            </div>
          ) : result?.ok ? (
            <p className="text-muted-foreground text-[12px]">{t("empty")}</p>
          ) : result && !result.ok ? (
            <p className="text-muted-foreground text-[12px]">{t("noHelper")}</p>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
