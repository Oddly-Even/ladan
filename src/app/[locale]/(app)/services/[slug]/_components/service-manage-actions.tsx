"use client";

/**
 * Archive/unarchive + delete for a service. Deleting removes only the
 * declaration and its links — the confirm copy says so explicitly, because the
 * one thing this surface must never imply is that credentials or knowledge go
 * with it.
 */
import { useState } from "react";
import { useRouter } from "@/i18n/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  archiveServiceAction,
  deleteServiceAction,
  unarchiveServiceAction,
} from "@/app/actions/services";

export function ServiceManageActions({ slug, archived }: { slug: string; archived: boolean }) {
  const t = useTranslations("Services.detail");
  const router = useRouter();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);

  async function run(fn: () => Promise<unknown>, successKey: "toastArchived" | "toastUnarchived") {
    setBusy(true);
    try {
      await fn();
      toast.success(t(successKey));
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastErrorFallback"));
    } finally {
      setBusy(false);
    }
  }

  async function onDelete() {
    setBusy(true);
    try {
      await deleteServiceAction(slug);
      toast.success(t("toastDeleted"));
      router.push("/services");
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastErrorFallback"));
      setBusy(false);
    }
  }

  return (
    <div className="flex items-center gap-2">
      {archived ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => run(() => unarchiveServiceAction(slug), "toastUnarchived")}
        >
          {t("unarchive")}
        </Button>
      ) : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => run(() => archiveServiceAction(slug), "toastArchived")}
        >
          {t("archive")}
        </Button>
      )}
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={busy}
        className="text-destructive"
        onClick={() => setConfirmDelete(true)}
      >
        {t("delete")}
      </Button>
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={t("deleteConfirmTitle")}
        description={t("deleteConfirmBody")}
        confirmLabel={t("deleteConfirm")}
        cancelLabel={t("cancel")}
        onConfirm={onDelete}
      />
    </div>
  );
}
