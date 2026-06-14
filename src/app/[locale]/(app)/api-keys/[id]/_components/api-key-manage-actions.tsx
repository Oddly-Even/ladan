"use client";

import { useState } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/form-dialog";
import { DangerZone, DangerZoneRow } from "@/components/danger-zone";
import { deleteApiKeyAction, revokeApiKeyAction, rotateApiKeyAction } from "@/app/actions/api-keys";
import { stashBearer } from "../../_components/bearer-handoff";

/**
 * Lifecycle actions for a grant — rotate the secret, revoke, delete. Lives in
 * the Settings tab, separate from the access editor so the destructive surface
 * is off the main editing path.
 */
export function ApiKeyManageActions({ apiKeyId, revoked }: { apiKeyId: string; revoked: boolean }) {
  const t = useTranslations("ApiKeys.detail");
  const tToast = useTranslations("ApiKeys.toast");
  const tErr = useTranslations("ApiKeys.errors");
  const router = useRouter();

  const [rotating, setRotating] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmRotate, setConfirmRotate] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  async function onRotate() {
    setRotating(true);
    try {
      const rotated = await rotateApiKeyAction(apiKeyId);
      stashBearer(apiKeyId, rotated.cleartext);
      toast.success(tToast("rotated"));
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tErr("rotateFailed"));
    } finally {
      setRotating(false);
      setConfirmRotate(false);
    }
  }

  async function onRevoke() {
    setRevoking(true);
    try {
      await revokeApiKeyAction(apiKeyId);
      toast.success(tToast("revoked"));
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tErr("revokeFailed"));
    } finally {
      setRevoking(false);
      setConfirmRevoke(false);
    }
  }

  async function onDelete() {
    setDeleting(true);
    try {
      await deleteApiKeyAction(apiKeyId);
      toast.success(tToast("deleted"));
      router.push("/api-keys");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tErr("updateFailed"));
      setDeleting(false);
      setConfirmDelete(false);
    }
  }

  return (
    <div className="grid gap-4">
      <Card>
        <CardHeader>
          <CardTitle>{t("rotateSectionTitle")}</CardTitle>
          <CardDescription>
            {revoked ? t("rotateReactivateSubtitle") : t("rotateSubtitle")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {/* Rotate clears `revokedAt`, so it doubles as "reactivate" for a revoked grant. */}
          <Button variant="outline" onClick={() => setConfirmRotate(true)} disabled={rotating}>
            {rotating ? t("rotating") : revoked ? t("reactivateButton") : t("rotateButton")}
          </Button>
        </CardContent>
      </Card>

      <DangerZone title={t("dangerZoneTitle")} description={t("dangerZoneSubtitle")}>
        <DangerZoneRow
          title={t("revokeSectionTitle")}
          description={t("revokeSubtitle")}
          action={
            revoked ? (
              <span className="text-muted-foreground text-[12px]">{t("revokedAlready")}</span>
            ) : (
              <Button variant="outline" onClick={() => setConfirmRevoke(true)} disabled={revoking}>
                {revoking ? t("revoking") : t("revokeButton")}
              </Button>
            )
          }
        />
        <DangerZoneRow
          title={t("deleteSectionTitle")}
          description={t("deleteSubtitle")}
          action={
            <Button
              variant="destructive"
              onClick={() => setConfirmDelete(true)}
              disabled={deleting}
            >
              {deleting ? t("deleting") : t("deleteButton")}
            </Button>
          }
        />
      </DangerZone>

      <ConfirmDialog
        open={confirmRotate}
        onOpenChange={setConfirmRotate}
        title={t("rotateSectionTitle")}
        description={t("rotateConfirm")}
        pending={rotating}
        confirmLabel={rotating ? t("rotating") : t("rotateButton")}
        onConfirm={onRotate}
      />
      <ConfirmDialog
        open={confirmRevoke}
        onOpenChange={setConfirmRevoke}
        title={t("revokeSectionTitle")}
        description={t("revokeConfirm")}
        destructive
        pending={revoking}
        confirmLabel={revoking ? t("revoking") : t("revokeButton")}
        onConfirm={onRevoke}
      />
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={t("deleteSectionTitle")}
        description={t("deleteConfirm")}
        destructive
        pending={deleting}
        confirmLabel={deleting ? t("deleting") : t("deleteButton")}
        onConfirm={onDelete}
      />
    </div>
  );
}
