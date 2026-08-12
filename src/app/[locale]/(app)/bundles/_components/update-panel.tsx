"use client";

import { useState } from "react";
import { ArrowRight, CircleAlert, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Card, CardContent } from "@/components/ui/card";
import { applyBundleUpdatesAction, resolveBundleReviewAction } from "@/app/actions/bundles";

type Conflict = {
  resourceKey: string;
  kind: string;
  title: string;
  upstream: unknown;
  local: unknown;
};

/**
 * The staged update: a one-click batch for everything safe, and the review
 * queue for everything that isn't — ONE CARD AT A TIME, deliberately. A list of
 * twenty conflicts with twenty dropdowns invites clicking through; one card
 * with three plainly-worded buttons is a decision.
 *
 * The three resolutions are the whole vocabulary. "Behåll er version" is the one
 * worth reading twice: it keeps the local text and still advances the baseline,
 * so the operator is asked again only if the publisher changes it again.
 */
export function UpdatePanel({
  bundleId,
  fromVersion,
  toVersion,
  cleanCount,
  conflicts,
  obsolete,
  restorable,
}: {
  bundleId: string;
  fromVersion: string;
  toVersion: string;
  cleanCount: number;
  conflicts: Conflict[];
  obsolete: { resourceKey: string; title: string; pristine: boolean }[];
  restorable: { resourceKey: string; title: string }[];
}) {
  const t = useTranslations("Bundles");
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const current = conflicts[0];

  async function run(work: () => Promise<unknown>, success: string) {
    setBusy(true);
    try {
      await work();
      toast.success(success);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("update.failed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="grid gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-foreground text-[15px] font-semibold tracking-[-0.01em]">
          {t("update.title")}
        </h2>
        <Badge variant="outline" className="font-mono text-[11px]">
          {fromVersion}
        </Badge>
        <ArrowRight className="text-muted-foreground size-3.5" aria-hidden />
        <Badge variant="soft" className="font-mono text-[11px]">
          {toVersion}
        </Badge>
      </div>

      {cleanCount > 0 ? (
        <Card>
          <CardContent className="flex flex-wrap items-center justify-between gap-3 pt-6">
            <div className="min-w-0">
              <p className="text-foreground text-sm font-medium">
                {t("update.cleanTitle", { count: cleanCount })}
              </p>
              <p className="text-muted-foreground text-[13px]">{t("update.cleanBody")}</p>
            </div>
            <Button
              disabled={busy}
              onClick={() =>
                void run(
                  () => applyBundleUpdatesAction({ bundleId }),
                  t("update.cleanApplied", { count: cleanCount }),
                )
              }
            >
              {t("update.applyClean")}
            </Button>
          </CardContent>
        </Card>
      ) : null}

      {current ? (
        <Card>
          <CardContent className="grid gap-4 pt-6">
            <div className="flex items-center gap-2">
              <CircleAlert className="text-warning size-4 shrink-0" aria-hidden />
              <span className="text-foreground text-sm font-medium">{current.title}</span>
              <Badge variant="outline" className="font-mono text-[11px]">
                {current.kind}
              </Badge>
              <span className="text-muted-foreground ml-auto text-xs">
                {t("update.queuePosition", { remaining: conflicts.length })}
              </span>
            </div>
            <p className="text-fg-2 text-[13px]">{t("update.conflictExplainer")}</p>

            <div className="grid gap-3 md:grid-cols-2">
              <DiffColumn label={t("update.yours")} value={current.local} />
              <DiffColumn label={t("update.publishers")} value={current.upstream} upstream />
            </div>

            <div className="flex flex-wrap gap-2">
              <Button
                disabled={busy}
                onClick={() =>
                  void run(
                    () =>
                      resolveBundleReviewAction({
                        bundleId,
                        resourceKey: current.resourceKey,
                        resolution: "adopt",
                      }),
                    t("update.adopted"),
                  )
                }
              >
                {t("update.adopt")}
              </Button>
              <Button
                variant="outline"
                disabled={busy}
                onClick={() =>
                  void run(
                    () =>
                      resolveBundleReviewAction({
                        bundleId,
                        resourceKey: current.resourceKey,
                        resolution: "keep",
                      }),
                    t("update.kept"),
                  )
                }
              >
                {t("update.keep")}
              </Button>
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() =>
                  void run(
                    () =>
                      resolveBundleReviewAction({
                        bundleId,
                        resourceKey: current.resourceKey,
                        resolution: "detach",
                      }),
                    t("update.detached"),
                  )
                }
              >
                {t("update.detach")}
              </Button>
            </div>
            <p className="text-muted-foreground text-xs">{t("update.keepExplainer")}</p>
          </CardContent>
        </Card>
      ) : null}

      {obsolete.length > 0 ? (
        <Callout title={t("update.obsoleteTitle", { count: obsolete.length })}>
          {t("update.obsoleteBody")}
        </Callout>
      ) : null}

      {restorable.length > 0 ? (
        <Callout
          icon={<RotateCcw className="size-4" aria-hidden />}
          title={t("update.restorableTitle", { count: restorable.length })}
        >
          {t("update.restorableBody")}
        </Callout>
      ) : null}
    </section>
  );
}

/**
 * One side of the conflict. Canonicals are small JSON objects, so a
 * pretty-printed block is honest and per-kind — a `curated-doc` shows its
 * markdown, a recipe shows its fields — without a rendering layer per kind.
 */
function DiffColumn({
  label,
  value,
  upstream = false,
}: {
  label: string;
  value: unknown;
  upstream?: boolean;
}) {
  const body =
    value && typeof value === "object" && "content" in value
      ? String((value as { content: unknown }).content)
      : JSON.stringify(value, null, 2);
  return (
    <div className="grid gap-1.5">
      <span className="text-muted-foreground text-xs font-medium">{label}</span>
      <pre
        className={
          upstream
            ? "border-brand-ring/40 bg-brand-muted/40 max-h-64 overflow-auto rounded-lg border px-3 py-2 font-mono text-[12px] whitespace-pre-wrap"
            : "border-border-soft bg-surface-2 max-h-64 overflow-auto rounded-lg border px-3 py-2 font-mono text-[12px] whitespace-pre-wrap"
        }
      >
        {body}
      </pre>
    </div>
  );
}
