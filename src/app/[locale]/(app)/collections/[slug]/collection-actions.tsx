"use client";

import { useState } from "react";
import { useRouter } from "@/i18n/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { ConfirmDialog } from "@/components/ui/form-dialog";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { deleteCollectionAction } from "@/app/actions/collections";
import { EditCollectionDialog } from "./edit-collection-dialog";

type Props = { slug: string; name: string };

export function CollectionActions({ slug, name }: Props) {
  const router = useRouter();
  const t = useTranslations("Collections.actions");
  const tCommon = useTranslations("Common");
  const [editing, setEditing] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  async function onConfirmDelete() {
    setDeleting(true);
    try {
      const result = await deleteCollectionAction(slug);
      if (!result.found) {
        toast.message(t("toastAlreadyGone"));
      } else {
        toast.success(t("toastDeleted"));
      }
      router.replace("/collections");
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastDeleteFailed"));
    } finally {
      setDeleting(false);
      setConfirmingDelete(false);
    }
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button size="icon-sm" variant="ghost" aria-label={t("ariaLabel")}>
              <MoreHorizontal />
            </Button>
          }
        />
        <DropdownMenuContent align="end">
          <DropdownMenuItem onClick={() => setEditing(true)}>
            <Pencil />
            {t("edit")}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={() => setConfirmingDelete(true)}>
            <Trash2 />
            {t("delete")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <EditCollectionDialog
        slug={slug}
        initialName={name}
        open={editing}
        onOpenChange={setEditing}
      />

      <ConfirmDialog
        open={confirmingDelete}
        onOpenChange={setConfirmingDelete}
        title={t("deleteDialog.title")}
        descriptionClassName="grid gap-2"
        description={
          <>
            <span>
              {t.rich("deleteDialog.body", { slug, code: (chunks) => <code>{chunks}</code> })}
            </span>
            <span className="text-destructive">
              {t.rich("deleteDialog.warning", { code: (chunks) => <code>{chunks}</code> })}
            </span>
          </>
        }
        destructive
        pending={deleting}
        confirmLabel={deleting ? t("deleteDialog.deleting") : tCommon("delete")}
        onConfirm={onConfirmDelete}
      />
    </>
  );
}
