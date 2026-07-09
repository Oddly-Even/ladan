"use client";

import { useEffect, useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { ArrowRight, CircleCheck, Loader2 } from "lucide-react";

import { Link, useRouter } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { Chip } from "@/app/[locale]/(app)/_components/run-progress-parts";
import { setupSourcesStatusAction } from "@/app/actions/space-setup";
import type { SetupSourceRef, SetupSourceStatus } from "@/lib/commands/space-setup";

export type SetupSource = SetupSourceRef;

const STATE_VARIANT: Record<
  SetupSourceStatus["state"],
  "soft" | "success" | "destructive" | "neutral"
> = {
  queued: "neutral",
  running: "soft",
  done: "success",
  failed: "destructive",
};

function isTerminal(s: SetupSourceStatus["state"]) {
  return s === "done" || s === "failed";
}

/**
 * Live indexing status for the sources the space-setup wizard just installed.
 * The wizard deliberately does NOT embed a test chat (testing the corpus belongs
 * in the operator's own chat client) — instead this panel makes it clear the
 * sources fetch in the background and shows each one move queued → running → klar.
 *
 * Self-polling, mirroring the eval/crawls live-progress pattern: 5 s while any
 * source is still working, paused while the tab is hidden, and it stops polling
 * once every source has reached a terminal state.
 */
export function SetupIndexingStatus({
  sources,
  slug,
  onAllDone,
}: {
  sources: SetupSource[];
  slug: string;
  /** Fires with `true` once every source reached a terminal state (and `false` while working). */
  onAllDone?: (done: boolean) => void;
}) {
  const t = useTranslations("SpaceSetup.indexing");
  const format = useFormatter();
  const router = useRouter();
  const [statuses, setStatuses] = useState<SetupSourceStatus[]>(
    sources.map((s) => ({ ...s, state: "queued", indexedCount: 0 })),
  );

  useEffect(() => {
    let alive = true;
    let wasActive = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    function schedule(ms: number) {
      if (timer) clearTimeout(timer);
      timer = setTimeout(poll, ms);
    }
    async function poll() {
      if (document.hidden) return; // resumed by the visibility handler
      try {
        const next = await setupSourcesStatusAction(sources);
        if (!alive) return;
        setStatuses(next);
        const active = next.some((s) => !isTerminal(s.state));
        onAllDone?.(!active);
        if (wasActive && !active) router.refresh(); // everything just finished
        wasActive = active;
        if (active) schedule(5_000); // stop polling once all terminal
      } catch {
        if (alive) schedule(10_000);
      }
    }
    function onVisibility() {
      if (document.hidden) {
        if (timer) clearTimeout(timer);
        timer = null;
      } else {
        poll();
      }
    }
    document.addEventListener("visibilitychange", onVisibility);
    poll();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [sources, router, onAllDone]);

  const allDone = statuses.every((s) => isTerminal(s.state));

  return (
    <section className="grid gap-3">
      <div className="grid gap-1">
        <div className="flex items-center gap-2 text-sm font-medium">
          {allDone ? (
            <CircleCheck className="text-success size-4" aria-hidden />
          ) : (
            <Loader2 className="text-brand size-4 animate-spin" aria-hidden />
          )}
          {allDone ? t("headingDone") : t("heading")}
        </div>
        <p className="text-muted-foreground text-xs">{t("subline")}</p>
      </div>

      <ul className="border-border bg-card grid gap-2 rounded-lg border p-3">
        {statuses.map((s) => (
          <li key={s.sourceId} className="flex items-center justify-between gap-3 text-sm">
            <span className="min-w-0 truncate">{s.title}</span>
            <div className="flex shrink-0 items-center gap-2">
              {s.indexedCount > 0 ? (
                <Chip label={t("indexed")} value={format.number(s.indexedCount)} />
              ) : null}
              <Badge variant={STATE_VARIANT[s.state]}>{t(`state.${s.state}`)}</Badge>
            </div>
          </li>
        ))}
      </ul>

      <Link
        href={`/collections/${slug}`}
        className="text-brand inline-flex items-center gap-1 text-sm font-medium underline-offset-4 hover:underline"
      >
        {t("follow")}
        <ArrowRight className="size-3.5" />
      </Link>
    </section>
  );
}
