"use client";

/**
 * "Så hänger tjänsten ihop" — the mental model (kunskap → beteende → kanaler)
 * as an on-demand dialog instead of a permanent banner. The lesson lives here
 * and in the empty state; the list itself shows services, per the design
 * review ("lektionen bor på fel plats").
 */
import { ArrowRight } from "lucide-react";
import { useTranslations } from "next-intl";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

export function ServiceModelExplainer() {
  const t = useTranslations("Services.explainer");

  return (
    <Dialog>
      <DialogTrigger
        render={
          <button
            type="button"
            className="text-foreground/80 hover:text-foreground w-fit text-[13px] underline underline-offset-4"
          >
            {t("trigger")}
          </button>
        }
      />
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("body")}</DialogDescription>
        </DialogHeader>
        <div className="text-muted-foreground flex flex-wrap items-center gap-2 text-[12px]">
          <span className="bg-background border-border-subtle rounded-full border px-2.5 py-1">
            {t("knowledge")}
          </span>
          <ArrowRight className="size-3.5" aria-hidden />
          <span className="bg-background border-border-subtle rounded-full border px-2.5 py-1">
            {t("behavior")}
          </span>
          <ArrowRight className="size-3.5" aria-hidden />
          <span className="bg-background border-border-subtle rounded-full border px-2.5 py-1">
            {t("channels")}
          </span>
        </div>
        <p className="text-muted-foreground text-[12.5px] leading-relaxed">{t("footer")}</p>
      </DialogContent>
    </Dialog>
  );
}
