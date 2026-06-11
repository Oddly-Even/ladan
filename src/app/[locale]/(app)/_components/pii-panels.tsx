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
 * Dashboard panels for the two retroactive PII passes: remasking documents
 * masked under an older PII_MASK_KINDS setting, and backfilling the scan for
 * documents that have never been scanned (`pii_matches IS NULL`). Each shows
 * its stale count with a button that enqueues the pass on the file-ingest
 * worker now, instead of waiting for a worker restart / a manual CLI run.
 */

export function PiiMaskPanel({
  staleCount,
  canManage,
}: {
  staleCount: number;
  canManage: boolean;
}) {
  const t = useTranslations("Dashboard.piiMask");
  return (
    <PiiPassCard
      staleCount={staleCount}
      canManage={canManage}
      run={enqueuePiiRemaskAction}
      texts={{
        title: t("title"),
        current: t("current"),
        stale: t("stale"),
        staleBadge: t("staleBadge", { count: staleCount }),
        run: t("run"),
        enqueueFailed: t("enqueueFailed"),
        enqueued: (count) => t("enqueued", { count }),
      }}
    />
  );
}

export function PiiBackfillPanel({
  staleCount,
  canManage,
}: {
  staleCount: number;
  canManage: boolean;
}) {
  const t = useTranslations("Dashboard.piiBackfill");
  return (
    <PiiPassCard
      staleCount={staleCount}
      canManage={canManage}
      run={enqueuePiiBackfillAction}
      texts={{
        title: t("title"),
        current: t("current"),
        stale: t("stale"),
        staleBadge: t("staleBadge", { count: staleCount }),
        run: t("run"),
        enqueueFailed: t("enqueueFailed"),
        enqueued: (count) => t("enqueued", { count }),
      }}
    />
  );
}

function PiiPassCard({
  staleCount,
  canManage,
  run,
  texts,
}: {
  staleCount: number;
  canManage: boolean;
  run: () => Promise<{ enqueued: boolean; staleCount: number }>;
  texts: {
    title: string;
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
    <Card className="grid content-start gap-3 p-5">
      <div className="flex flex-wrap items-center gap-2">
        {current ? (
          <ShieldCheck className="text-success size-4" strokeWidth={1.75} />
        ) : (
          <ShieldAlert className="text-warning size-4" strokeWidth={1.75} />
        )}
        <span className="text-foreground text-[13px] font-medium">{texts.title}</span>
        {!current ? (
          <Badge variant="warning" className="tabular-nums">
            {texts.staleBadge}
          </Badge>
        ) : null}
        <span className="text-muted-foreground ml-auto text-[12px]">
          {current ? texts.current : texts.stale}
        </span>
      </div>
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
    </Card>
  );
}
