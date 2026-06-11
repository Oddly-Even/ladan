"use client";

import { useTranslations } from "next-intl";
import { Info, TriangleAlert } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";

export type StandbyCellInfo = {
  /** Standby credential label. */
  label: string;
  kind: "embedding" | "transcription";
  modelDisplayName: string;
  activeModelName: string;
  /** Wire id the standby serves, or null when identical to the active one. */
  standbyModelName: string | null;
  /**
   * True when the standby's wire id is ALSO registered as a separate model
   * row under the standby credential — that duplicate blocks the swap.
   */
  duplicateRegistration: boolean;
};

/**
 * The "provider" column on a model row in the models-at-root layout: the
 * active credential label, and — when a standby is configured — a second
 * muted line naming the standby plus an info popover with both wire ids
 * and the duplicate-registration warning. Swap and configuration live in
 * the edit dialog, not here.
 */
export function ProvidersCell({
  providerLabel,
  standby,
}: {
  providerLabel: string;
  standby: StandbyCellInfo | null;
}) {
  const t = useTranslations("Providers.standby");

  return (
    <div className="min-w-0">
      <div className="truncate text-[12px]">{providerLabel}</div>
      {standby ? (
        <div className="text-muted-foreground flex items-center gap-0.5 text-[11px]">
          <span className="truncate">{t("standbyInfo", { label: standby.label })}</span>
          <Popover>
            <PopoverTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={t("infoAria", { model: standby.modelDisplayName })}
                >
                  {standby.duplicateRegistration ? (
                    <TriangleAlert className="size-3.5 text-amber-600 dark:text-amber-500" />
                  ) : (
                    <Info className="size-3.5" />
                  )}
                </Button>
              }
            />
            <PopoverContent align="start" className="w-80">
              <PopoverHeader>
                <PopoverTitle>{t("infoTitle", { model: standby.modelDisplayName })}</PopoverTitle>
                <PopoverDescription className="text-xs">
                  {standby.kind === "embedding" ? t("infoProbeNote") : t("helpTranscription")}
                </PopoverDescription>
              </PopoverHeader>
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
                <dt className="text-muted-foreground">{t("infoActiveWireId")}</dt>
                <dd className="truncate font-mono">{standby.activeModelName}</dd>
                <dt className="text-muted-foreground">{t("infoStandbyWireId")}</dt>
                <dd className="truncate font-mono">
                  {standby.standbyModelName ?? t("infoSameWireId")}
                </dd>
              </dl>
              {standby.duplicateRegistration ? (
                <p className="flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-500">
                  <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                  {t("infoDuplicateWarning")}
                </p>
              ) : null}
            </PopoverContent>
          </Popover>
        </div>
      ) : null}
    </div>
  );
}
