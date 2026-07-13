"use client";

/**
 * Mode 02's realtime driver. Renders nothing — polls the indexing status
 * every 5s (paused while the tab is hidden, mirroring
 * crawls/[sourceId]/_components/run-poll-context.tsx) and calls
 * `router.refresh()` whenever the numbers move, indexing finishes, or the
 * chain's first broken link changes (åtkomst created → receipt headline).
 * The server recomposes the whole brief, so copy and section stay coherent.
 */
import { useEffect, useRef } from "react";
import { useRouter } from "@/i18n/navigation";
import { briefIndexingStatusAction, type BriefIndexingStatus } from "@/app/actions/brief";

const POLL_MS = 5_000;

export function BriefIndexingPoll() {
  const router = useRouter();
  const last = useRef<BriefIndexingStatus | null>(null);

  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    async function poll() {
      if (stop) return;
      if (document.hidden) {
        timer = setTimeout(poll, POLL_MS);
        return;
      }
      try {
        const status = await briefIndexingStatusAction();
        const prev = last.current;
        last.current = status;
        if (
          prev &&
          (prev.active !== status.active ||
            prev.pagesDone !== status.pagesDone ||
            prev.pagesTotal !== status.pagesTotal ||
            prev.firstBroken !== status.firstBroken)
        ) {
          router.refresh();
        }
        // Once indexing is done AND the chain is whole, the next refresh flips
        // the page out of mode 02 — no further polling needed.
        if (!status.active && status.firstBroken === null) {
          stop = true;
          return;
        }
      } catch {
        /* transient — next tick retries */
      }
      timer = setTimeout(poll, POLL_MS);
    }

    function onVisible() {
      if (!document.hidden && !stop) {
        if (timer) clearTimeout(timer);
        void poll();
      }
    }

    void poll();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stop = true;
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [router]);

  return null;
}
