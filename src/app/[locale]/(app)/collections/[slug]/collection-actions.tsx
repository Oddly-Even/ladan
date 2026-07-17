"use client";

import { useState } from "react";
import { useRouter } from "@/i18n/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Trash2 } from "lucide-react";
import { ConfirmDialog } from "@/components/ui/form-dialog";
import { Button } from "@/components/ui/button";
import { DangerZone, DangerZoneRow } from "@/components/danger-zone";
import { deleteCollectionAction } from "@/app/actions/collections";
import type { ServiceRef } from "@/lib/services/relations";
import { ServiceChips } from "@/app/[locale]/(app)/_components/service-refs";

type Props = {
  slug: string;
  /** Services declaring this space — deletion is blocked while any remain. */
  services?: ServiceRef[];
};

export function CollectionActions({ slug, services = [] }: Props) {
  const router = useRouter();
  const t = useTranslations("Collections.actions");
  const tCommon = useTranslations("Common");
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
      <DangerZone title={t("dangerZoneTitle")} description={t("dangerZoneSubtitle")}>
        <DangerZoneRow
          title={t("deleteSectionTitle")}
          description={
            services.length > 0 ? (
              <span className="grid gap-1.5">
                <span>{t("deleteBlockedByServices", { count: services.length })}</span>
                <ServiceChips services={services} anchor="knowledge" max={4} />
              </span>
            ) : (
              t("deleteSubtitle")
            )
          }
          action={
            <Button
              variant="destructive"
              onClick={() => setConfirmingDelete(true)}
              disabled={services.length > 0}
            >
              <Trash2 data-icon="inline-start" aria-hidden />
              {t("deleteButton")}
            </Button>
          }
        />
      </DangerZone>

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
