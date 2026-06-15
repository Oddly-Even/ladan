"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { deleteEneoConnectionAction } from "@/app/actions/eneo";

/**
 * Delete an Eneo connection and its stored service key. Deleting does not tear
 * down servers Ladan registered in Eneo for provisioned grants — the operator
 * unprovisions those from the grant pages first.
 */
export function DeleteConnectionButton({ id, label }: { id: string; label: string }) {
  const t = useTranslations("Eneo.connection");
  const tc = useTranslations("Common");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [, startTransition] = useTransition();

  function onConfirm() {
    startTransition(async () => {
      try {
        await deleteEneoConnectionAction(id);
        toast.success(t("toastDeleted"));
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("toastDeleteFailed"));
      }
    });
  }

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={t("deleteTooltip")}
        title={t("deleteTooltip")}
        onClick={() => setOpen(true)}
      >
        <Trash2 className="size-4" />
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={t("deleteTitle")}
        description={t("deleteConfirm", { label })}
        confirmLabel={t("deleteConfirmButton")}
        cancelLabel={tc("cancel")}
        onConfirm={onConfirm}
      />
    </>
  );
}
