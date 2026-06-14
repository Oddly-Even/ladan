"use client";

import { useTransition } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Loader2, RefreshCw, ShieldAlert, ShieldCheck } from "lucide-react";

import { useRouter } from "@/i18n/navigation";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { enqueuePiiBackfillAction, enqueuePiiRemaskAction } from "@/app/actions/health";

/**
 * Dashboard card for the two retroactive PII passes, consolidated into one
 * "Personuppgifter" panel with a labelled row each: remasking documents masked
 * under an older PII_MASK_KINDS setting, and backfilling the scan for documents
 * that have never been scanned (`pii_matches IS NULL`). Each row shows its stale
 * count with a button that enqueues that pass on the file-ingest worker now,
 * instead of waiting for a worker restart / a manual CLI run. The two passes are
 * independent jobs, so each row reports its own status and run button.
 */

export function PiiPanel({
  maskStaleCount,
  scanStaleCount,
  canManage,
}: {
  maskStaleCount: number;
  scanStaleCount: number;
  canManage: boolean;
}) {
  const t = useTranslations("Dashboard.pii");
  return (
    <Card className="grid content-start gap-3 p-5">
      <span className="text-foreground text-[13px] font-medium">{t("title")}</span>
      <div className="grid gap-4 sm:grid-cols-2">
        <PiiPassRow
          staleCount={maskStaleCount}
          canManage={canManage}
          run={enqueuePiiRemaskAction}
          texts={{
            label: t("mask.label"),
            current: t("mask.current"),
            stale: t("mask.stale"),
            staleBadge: t("mask.staleBadge", { count: maskStaleCount }),
            run: t("mask.run"),
            enqueueFailed: t("mask.enqueueFailed"),
            enqueued: (count) => t("mask.enqueued", { count }),
          }}
        />
        <PiiPassRow
          staleCount={scanStaleCount}
          canManage={canManage}
          run={enqueuePiiBackfillAction}
          texts={{
            label: t("scan.label"),
            current: t("scan.current"),
            stale: t("scan.stale"),
            staleBadge: t("scan.staleBadge", { count: scanStaleCount }),
            run: t("scan.run"),
            enqueueFailed: t("scan.enqueueFailed"),
            enqueued: (count) => t("scan.enqueued", { count }),
          }}
        />
      </div>
    </Card>
  );
}

function PiiPassRow({
  staleCount,
  canManage,
  run,
  texts,
}: {
  staleCount: number;
  canManage: boolean;
  run: () => Promise<{ enqueued: boolean; staleCount: number }>;
  texts: {
    label: string;
    current: string;
    stale: string;
    staleBadge: string;
    run: string;
    enqueueFailed: string;
    enqueued: (count: number) => string;
  };
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  const current = staleCount === 0;

  function onRun() {
    startTransition(async () => {
      try {
        const { staleCount: queued } = await run();
        toast.success(texts.enqueued(queued));
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : texts.enqueueFailed);
      }
    });
  }

  return (
    <div className="grid content-start gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {current ? (
          <ShieldCheck className="text-success size-4" strokeWidth={1.75} />
        ) : (
          <ShieldAlert className="text-warning size-4" strokeWidth={1.75} />
        )}
        <span className="text-foreground text-[13px] font-medium">{texts.label}</span>
        {!current ? (
          <Badge variant="warning" className="tabular-nums">
            {texts.staleBadge}
          </Badge>
        ) : null}
      </div>
      <span className="text-muted-foreground text-[12px]">
        {current ? texts.current : texts.stale}
      </span>
      {!current && canManage ? (
        <div>
          <Button type="button" size="sm" variant="outline" onClick={onRun} disabled={pending}>
            {pending ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <RefreshCw className="size-3.5" />
            )}
            {texts.run}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
