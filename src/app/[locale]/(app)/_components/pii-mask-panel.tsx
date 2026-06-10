"use client";

import { useTransition } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Loader2, RefreshCw, ShieldAlert, ShieldCheck } from "lucide-react";

import { useRouter } from "@/i18n/navigation";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { enqueuePiiRemaskAction } from "@/app/actions/health";

/**
 * Dashboard panel for the PII masking state: how many documents were masked
 * under an older PII_MASK_KINDS setting, with a button to run the remask pass
 * now instead of waiting for the next worker restart.
 */
export function PiiMaskPanel({
  staleCount,
  canManage,
}: {
  staleCount: number;
  canManage: boolean;
}) {
  const t = useTranslations("Dashboard.piiMask");
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  const current = staleCount === 0;

  function onRemask() {
    startTransition(async () => {
      try {
        const { staleCount: queued } = await enqueuePiiRemaskAction();
        toast.success(t("enqueued", { count: queued }));
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("enqueueFailed"));
      }
    });
  }

  return (
    <Card className="grid content-start gap-3 p-5">
      <div className="flex flex-wrap items-center gap-2">
        {current ? (
          <ShieldCheck className="text-success size-4" strokeWidth={1.75} />
        ) : (
          <ShieldAlert className="text-warning size-4" strokeWidth={1.75} />
        )}
        <span className="text-foreground text-[13px] font-medium">{t("title")}</span>
        {!current ? (
          <Badge variant="warning" className="tabular-nums">
            {t("staleBadge", { count: staleCount })}
          </Badge>
        ) : null}
        <span className="text-muted-foreground ml-auto text-[12px]">
          {current ? t("current") : t("stale")}
        </span>
      </div>
      {!current && canManage ? (
        <div>
          <Button type="button" size="sm" variant="outline" onClick={onRemask} disabled={pending}>
            {pending ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <RefreshCw className="size-3.5" />
            )}
            {t("run")}
          </Button>
        </div>
      ) : null}
    </Card>
  );
}
