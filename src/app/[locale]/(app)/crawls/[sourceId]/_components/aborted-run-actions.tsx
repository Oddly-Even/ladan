"use client";

import { useState, useTransition } from "react";
import { useRouter } from "@/i18n/navigation";
import { useTranslations } from "next-intl";
import { RotateCw, ScrollText } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { listRunPagesAction, triggerRunAction } from "@/app/actions/sources";
import type { CrawlRunPageRow } from "@/lib/sources/crawl-runs";
import { useRunPoll } from "./run-poll-context";
import { RunUrlsDialog, type UrlFilter } from "./trigger-run-button";

/**
 * Retry + view-log actions for the aborted-run banner. Kept a small client
 * island so the banner itself stays a Server Component. "Försök igen" re-runs
 * the source (same flow as the header run button); "Visa logg" opens the
 * reused run-pages dialog, defaulting to the errors view when the run failed.
 */
export function AbortedRunActions({
  collectionSlug,
  sourceId,
  runId,
  logFilter,
}: {
  collectionSlug: string | null;
  sourceId: string;
  runId: string;
  logFilter: UrlFilter;
}) {
  const t = useTranslations("Sources.detail.abortedRun");
  const tRun = useTranslations("Sources.detail");
  const router = useRouter();
  const { refreshNow } = useRunPoll();
  const [pending, startTransition] = useTransition();

  const [dialogOpen, setDialogOpen] = useState(false);
  const [pages, setPages] = useState<CrawlRunPageRow[]>([]);
  const [loading, setLoading] = useState(false);

  function retry() {
    if (!collectionSlug) {
      toast.error(tRun("noCollectionForRun"));
      return;
    }
    startTransition(async () => {
      try {
        await triggerRunAction(collectionSlug, sourceId, { force: false });
        toast.success(tRun("toastRunQueued"));
        refreshNow();
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : tRun("toastRunFailed"));
      }
    });
  }

  function showLog() {
    setDialogOpen(true);
    setLoading(true);
    listRunPagesAction(runId)
      .then((rows) => {
        setPages(rows);
        setLoading(false);
      })
      .catch(() => setLoading(false));
  }

  return (
    <>
      <div className="flex shrink-0 items-center gap-2">
        <Button variant="outline" size="sm" onClick={showLog}>
          <ScrollText className="size-3.5" />
          {t("viewLog")}
        </Button>
        <Button
          variant="default"
          size="sm"
          disabled={pending || !collectionSlug}
          onClick={retry}
          title={!collectionSlug ? tRun("noCollectionForRun") : undefined}
        >
          <RotateCw className="size-3.5" />
          {t("retry")}
        </Button>
      </div>

      <RunUrlsDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        pages={pages}
        filter={logFilter}
        loading={loading}
      />
    </>
  );
}
