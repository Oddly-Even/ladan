import { getFormatter, getTranslations } from "next-intl/server";
import { AlertTriangle, CheckCircle2, Database } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import type { DcatState } from "@/lib/dcat/consumer/types";

/**
 * Sync diagnostics for a `dcat` source: detected stream kind, last
 * success/error, feed cursor or catalog ETag, and dataset counts. Server
 * component, rendered from `crawl_source.dcat_state`.
 */
export async function DcatSyncCard({ state }: { state: DcatState | null }) {
  const t = await getTranslations("Sources.dcatSync");
  const format = await getFormatter();

  return (
    <Card className="mb-6 grid gap-3 px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <Database className="size-4" strokeWidth={1.75} aria-hidden />
        <span className="text-sm font-medium">{t("title")}</span>
        {state?.streamKind ? (
          <Badge variant="soft" className="font-mono">
            {t(`kind.${state.streamKind}`)}
          </Badge>
        ) : (
          <Badge variant="outline">{t("kindUnknown")}</Badge>
        )}
      </div>
      <dl className="text-muted-foreground grid gap-x-6 gap-y-1 text-[12px] sm:grid-cols-2">
        <div className="flex items-center gap-1.5">
          {state?.lastError ? (
            <AlertTriangle className="size-3.5 text-amber-600" aria-hidden />
          ) : (
            <CheckCircle2 className="size-3.5 text-emerald-600" aria-hidden />
          )}
          <dt>{t("lastSuccess")}</dt>
          <dd className="text-foreground">
            {state?.lastSuccessAt ? format.relativeTime(new Date(state.lastSuccessAt)) : t("never")}
          </dd>
        </div>
        {state?.counts ? (
          <div className="flex items-center gap-1.5">
            <dt>{t("counts")}</dt>
            <dd className="text-foreground">
              {t("countsValue", {
                datasets: state.counts.datasets,
                distributions: state.counts.distributions,
              })}
            </dd>
          </div>
        ) : null}
        {state?.streamKind === "dcat-ap-feed" && state.feedCursor ? (
          <div className="flex items-center gap-1.5">
            <dt>{t("cursor")}</dt>
            <dd className="text-foreground font-mono">{state.feedCursor}</dd>
          </div>
        ) : null}
        {state?.streamKind === "snapshot" && state.etag ? (
          <div className="flex items-center gap-1.5">
            <dt>{t("etag")}</dt>
            <dd className="text-foreground font-mono break-all">{state.etag}</dd>
          </div>
        ) : null}
      </dl>
      {state?.lastError ? (
        <p className="text-[12px] text-amber-700 dark:text-amber-500">
          {t("lastErrorLabel")}: {state.lastError.message}
        </p>
      ) : null}
    </Card>
  );
}
