"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ArrowUpRight, MoreHorizontal, Pencil, RefreshCw, Trash2 } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { listRunsAction, triggerRunAction, unlinkSourceAction } from "@/app/actions/sources";
import type { CrawlRunRow, CrawlSourceRow } from "@/lib/providers/types";
import { RunStatusPill } from "@/app/(app)/_components/run-status-pill";
import { EditSourceDialog } from "./edit-source-dialog";

type SourcePublic = Omit<CrawlSourceRow, "httpAuthPassEncrypted">;

export function SourceCard({
  source,
  collectionSlug,
}: {
  source: SourcePublic;
  collectionSlug: string;
}) {
  const router = useRouter();
  const [runs, setRuns] = useState<CrawlRunRow[] | null>(null);
  const [editing, setEditing] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [, startTransition] = useTransition();

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    async function tick() {
      const next = await listRunsAction(source.id);
      if (cancelled) return;
      setRuns(next);
      const hasActive = next.some((r) => r.status === "queued" || r.status === "running");
      timer = setTimeout(tick, hasActive ? 3_000 : 15_000);
    }
    tick();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [source.id]);

  function onTrigger(opts: { force?: boolean } = {}) {
    startTransition(async () => {
      try {
        await triggerRunAction(collectionSlug, source.id, opts);
        toast.success(opts.force ? "Forced re-crawl queued (cache bypassed)" : "Run queued");
        const next = await listRunsAction(source.id);
        setRuns(next);
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Failed to queue run");
      }
    });
  }

  async function onConfirmDelete() {
    setDeleting(true);
    try {
      const result = await unlinkSourceAction(collectionSlug, source.id);
      switch (result.kind) {
        case "unlinked":
          toast.success(
            `Removed from this collection. Source is still used by ${result.remainingLinkCount} other collection(s).`,
          );
          break;
        case "unlinked-and-deleted":
          toast.success("Source removed (was only used here; pages + runs cascaded out).");
          break;
        case "not-linked":
          toast.message("Source was already unlinked.");
          break;
      }
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to remove source");
    } finally {
      setDeleting(false);
      setConfirmingDelete(false);
    }
  }

  const detailHref = `/sources/${source.id}?from=${encodeURIComponent(collectionSlug)}`;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">
          <Link
            href={detailHref}
            className="group/url hover:text-brand inline-flex items-center gap-1 transition-colors"
          >
            <span className="truncate">{source.url}</span>
            <ArrowUpRight
              aria-hidden
              strokeWidth={1.75}
              className="text-muted-foreground size-3.5 opacity-0 transition-opacity duration-150 group-hover/url:opacity-100"
            />
          </Link>
        </CardTitle>
        <CardDescription className="flex flex-wrap items-center gap-2 text-xs">
          <Badge variant="outline">{source.crawlType}</Badge>
          <Badge variant="outline">depth {source.depth}</Badge>
          {source.httpAuthUser ? (
            <Badge variant="outline">basic auth: {source.httpAuthUser}</Badge>
          ) : null}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3 text-xs">
        <div className="flex items-center justify-between">
          <span className="text-muted-foreground">Recent runs</span>
          <div className="flex items-center gap-1">
            <Button size="sm" variant="outline" onClick={() => onTrigger()}>
              Run now
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button size="icon-sm" variant="ghost" aria-label="Source actions">
                    <MoreHorizontal />
                  </Button>
                }
              />
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => onTrigger({ force: true })}>
                  <RefreshCw />
                  Force re-crawl (bypass cache)
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setEditing(true)}>
                  <Pencil />
                  Edit
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" onClick={() => setConfirmingDelete(true)}>
                  <Trash2 />
                  Remove
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
        {runs === null ? (
          <div className="text-muted-foreground">Loading…</div>
        ) : runs.length === 0 ? (
          <div className="text-muted-foreground">No runs yet.</div>
        ) : (
          <ul className="grid gap-1">
            {runs.slice(0, 5).map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-2">
                  <RunStatusPill status={r.status} terminationReason={r.terminationReason} />
                  <span className="text-muted-foreground font-mono">{r.pagesCount} page(s)</span>
                </span>
                <span className="text-muted-foreground font-mono">
                  {r.finishedAt
                    ? new Date(r.finishedAt).toLocaleString()
                    : new Date(r.createdAt).toLocaleString()}
                </span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>

      <EditSourceDialog
        collectionSlug={collectionSlug}
        source={source}
        open={editing}
        onOpenChange={setEditing}
      />

      <Dialog open={confirmingDelete} onOpenChange={setConfirmingDelete}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Remove source from this collection?</DialogTitle>
            <DialogDescription>
              The source link to <code>{collectionSlug}</code> will be deleted. If this source is
              not referenced by any other Collection, it will be fully removed along with its pages,
              chunks, and embeddings.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setConfirmingDelete(false)} disabled={deleting}>
              Cancel
            </Button>
            <Button variant="destructive" onClick={onConfirmDelete} disabled={deleting}>
              {deleting ? "Removing…" : "Remove"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
