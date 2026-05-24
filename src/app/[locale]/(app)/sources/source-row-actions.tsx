"use client";

import { useState } from "react";
import { useRouter } from "@/i18n/navigation";
import { toast } from "sonner";
import { MoreHorizontal, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { deleteSourceStandaloneAction } from "@/app/actions/sources";

export function SourceRowActions({
  sourceId,
  sourceUrl,
  linkedCollections,
}: {
  sourceId: string;
  sourceUrl: string;
  linkedCollections: { name: string }[];
}) {
  const t = useTranslations("Sources.index");
  const tCommon = useTranslations("Common");
  const router = useRouter();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  async function onConfirmDelete() {
    setDeleting(true);
    try {
      const result = await deleteSourceStandaloneAction(sourceId);
      switch (result.kind) {
        case "deleted":
          toast.success(t("deleteDialog.toastDeleted"));
          break;
        case "still-linked":
          toast.error(
            t("deleteDialog.toastStillLinked", { count: result.linkedCollectionIds.length }),
          );
          break;
        case "not-found":
          toast.error(t("deleteDialog.toastNotFound"));
          break;
      }
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("deleteDialog.toastFailed"));
    } finally {
      setDeleting(false);
      setConfirmOpen(false);
    }
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button size="icon-sm" variant="ghost" aria-label={t("actionsAriaLabel")}>
              <MoreHorizontal />
            </Button>
          }
        />
        <DropdownMenuContent align="end">
          <DropdownMenuItem variant="destructive" onClick={() => setConfirmOpen(true)}>
            <Trash2 />
            {t("delete")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{t("deleteDialog.title")}</DialogTitle>
            <DialogDescription>
              {linkedCollections.length > 0
                ? t("deleteDialog.bodyLinked", { url: sourceUrl, count: linkedCollections.length })
                : t("deleteDialog.bodyOrphan", { url: sourceUrl })}
            </DialogDescription>
            {linkedCollections.length > 0 ? (
              <ul className="text-destructive mt-2 list-disc pl-5 text-sm">
                {linkedCollections.map((c) => (
                  <li key={c.name}>{c.name}</li>
                ))}
              </ul>
            ) : null}
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setConfirmOpen(false)} disabled={deleting}>
              {tCommon("cancel")}
            </Button>
            <Button variant="destructive" onClick={onConfirmDelete} disabled={deleting}>
              {deleting ? t("deleteDialog.deleting") : t("deleteDialog.confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
