"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { MoreHorizontal, Play, RefreshCw, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { Link } from "@/i18n/navigation";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TableCell, TableRow } from "@/components/ui/table";
import { triggerRunAction, unlinkSourceAction } from "@/app/actions/sources";
import type { CrawlSourceRow } from "@/lib/providers/types";

type SourcePublic = Omit<CrawlSourceRow, "httpAuthPassEncrypted">;

export function SourceRow({
  source,
  collectionSlug,
  hasEmbeddings,
  lastFetchedAt,
}: {
  source: SourcePublic;
  collectionSlug: string;
  hasEmbeddings: boolean;
  lastFetchedAt: string | null;
}) {
  const t = useTranslations("Collections.sources.card");
  const tCommon = useTranslations("Common");
  const router = useRouter();
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [, startTransition] = useTransition();

  function onTrigger(opts: { force?: boolean } = {}) {
    startTransition(async () => {
      try {
        await triggerRunAction(collectionSlug, source.id, opts);
        toast.success(opts.force ? t("toastForceQueued") : t("toastRunQueued"));
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("toastRunFailed"));
      }
    });
  }

  async function onConfirmDelete() {
    setDeleting(true);
    try {
      const result = await unlinkSourceAction(collectionSlug, source.id);
      switch (result.kind) {
        case "unlinked":
          toast.success(t("toastUnlinked", { count: result.remainingLinkCount }));
          break;
        case "unlinked-and-deleted":
          toast.success(t("toastUnlinkedAndDeleted"));
          break;
        case "not-linked":
          toast.message(t("toastNotLinked"));
          break;
      }
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastRemoveFailed"));
    } finally {
      setDeleting(false);
      setConfirmingDelete(false);
    }
  }

  const detailHref = `/sources/${source.id}?from=${encodeURIComponent(collectionSlug)}`;

  return (
    <>
      <TableRow className="hover:bg-surface-2">
        <TableCell className="overflow-hidden px-4 py-2">
          <Link
            href={detailHref}
            className="hover:text-brand block truncate font-mono text-[12px] transition-colors"
          >
            {source.url}
          </Link>
        </TableCell>
        <TableCell className="py-2">
          {!hasEmbeddings ? (
            <Badge variant="warning" className="text-[10px]">
              {t("notEmbeddedYet")}
            </Badge>
          ) : (
            <Badge variant="success" className="text-[10px]">
              {t("embedded")}
            </Badge>
          )}
        </TableCell>
        <TableCell className="text-muted-foreground py-2 text-right font-mono text-[11px]">
          {lastFetchedAt ?? "—"}
        </TableCell>
        <TableCell className="py-2 pr-4">
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button size="icon-sm" variant="ghost" aria-label={t("actionsAriaLabel")}>
                  <MoreHorizontal />
                </Button>
              }
            />
            <DropdownMenuContent align="end" className="w-auto whitespace-nowrap">
              <DropdownMenuItem onClick={() => onTrigger()}>
                <Play />
                {t("runNow")}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => onTrigger({ force: true })}>
                <RefreshCw />
                {t("forceRecrawl")}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onClick={() => setConfirmingDelete(true)}>
                <Trash2 />
                {t("remove")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </TableCell>
      </TableRow>

      <Dialog open={confirmingDelete} onOpenChange={setConfirmingDelete}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{t("removeDialog.title")}</DialogTitle>
            <DialogDescription>
              {t.rich("removeDialog.body", {
                slug: collectionSlug,
                code: (chunks) => <code>{chunks}</code>,
              })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setConfirmingDelete(false)}>
              {tCommon("cancel")}
            </Button>
            <Button variant="destructive" onClick={onConfirmDelete} disabled={deleting}>
              {deleting ? tCommon("loading") : tCommon("delete")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
