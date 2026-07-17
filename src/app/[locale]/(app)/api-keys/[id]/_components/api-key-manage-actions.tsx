"use client";

import { useState } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ConfirmDialog, FormDialog } from "@/components/ui/form-dialog";
import { DangerZone, DangerZoneRow } from "@/components/danger-zone";
import {
  deleteApiKeyAction,
  duplicateApiKeyAction,
  revokeApiKeyAction,
  rotateApiKeyAction,
} from "@/app/actions/api-keys";
import { rotateServiceChannelAction } from "@/app/actions/services";
import { Link } from "@/i18n/navigation";
import type { ServiceChannelMode } from "@/lib/schemas/service";
import type { ServiceRef } from "@/lib/services/relations";
import { stashBearer } from "../../_components/bearer-handoff";

/**
 * Lifecycle actions for a grant — duplicate, rotate the secret, revoke, delete.
 * Lives in the Settings tab, separate from the access editor so the destructive
 * surface is off the main editing path.
 *
 * SERVICE-OWNED grants keep duplicate (the copy is explicitly standalone) but
 * swap the raw lifecycle verbs: rotation goes through the service-aware action
 * (mode-aware — a managed channel re-provisions instead of handing out a
 * bearer; a completion-chat channel has nothing to rotate), and revoke/delete
 * are replaced by a pointer to the service's unpublish.
 */
export function ApiKeyManageActions({
  apiKeyId,
  name,
  revoked,
  service = null,
  channelMode = null,
}: {
  apiKeyId: string;
  name: string;
  revoked: boolean;
  /** Owning service when the grant is a service channel. */
  service?: ServiceRef | null;
  channelMode?: ServiceChannelMode | null;
}) {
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
  const [duplicateOpen, setDuplicateOpen] = useState(false);
  const [duplicating, setDuplicating] = useState(false);
  const [copyName, setCopyName] = useState("");

  function openDuplicate() {
    setCopyName(t("duplicateNameDefault", { name }));
    setDuplicateOpen(true);
  }

  async function onDuplicate(e: React.FormEvent) {
    e.preventDefault();
    setDuplicating(true);
    try {
      const created = await duplicateApiKeyAction(apiKeyId, copyName.trim() || undefined);
      // Hand the new grant's one-time bearer to its own page (same flow as create/rotate).
      stashBearer(created.id, created.cleartext);
      toast.success(tToast("duplicated"));
      router.push(`/api-keys/${created.id}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tErr("duplicateFailed"));
      setDuplicating(false);
    }
  }

  async function onRotate() {
    setRotating(true);
    try {
      if (service) {
        const result = await rotateServiceChannelAction(service.slug, apiKeyId);
        if (result.cleartext) stashBearer(apiKeyId, result.cleartext);
        toast.success(result.cleartext ? tToast("rotated") : tToast("rotatedReprovisioned"));
      } else {
        const rotated = await rotateApiKeyAction(apiKeyId);
        stashBearer(apiKeyId, rotated.cleartext);
        toast.success(tToast("rotated"));
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tErr("rotateFailed"));
    } finally {
      // Managed rotation failures persist Attention state on the channel; the
      // service/grant views must refresh on both success and failure.
      router.refresh();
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

  // A completion-chat channel's bearer is internal and unusable — nothing to
  // rotate; the service unpublish deletes endpoint + grant together.
  const showRotate = !(service && channelMode === "completion_chat");

  return (
    <div className="grid gap-4">
      <Card>
        <CardHeader>
          <CardTitle>{t("duplicateSectionTitle")}</CardTitle>
          <CardDescription>
            {service ? t("serviceOwned.duplicateSubtitle") : t("duplicateSubtitle")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Button variant="outline" onClick={openDuplicate} disabled={duplicating}>
            {t("duplicateButton")}
          </Button>
        </CardContent>
      </Card>

      {showRotate ? (
        <Card>
          <CardHeader>
            <CardTitle>{t("rotateSectionTitle")}</CardTitle>
            <CardDescription>
              {service && channelMode === "managed_integration"
                ? t("serviceOwned.rotateManagedSubtitle")
                : revoked
                  ? t("rotateReactivateSubtitle")
                  : t("rotateSubtitle")}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {/* Rotate clears `revokedAt`, so it doubles as "reactivate" for a revoked grant. */}
            <Button variant="outline" onClick={() => setConfirmRotate(true)} disabled={rotating}>
              {rotating ? t("rotating") : revoked ? t("reactivateButton") : t("rotateButton")}
            </Button>
          </CardContent>
        </Card>
      ) : null}

      {service ? (
        <Card>
          <CardHeader>
            <CardTitle>{t("serviceOwned.lifecycleTitle")}</CardTitle>
            <CardDescription>
              {t("serviceOwned.lifecycleBody", { service: service.name })}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Link
              href={`/services/${service.slug}#channels`}
              className="text-foreground hover:text-brand text-[13px] font-medium underline-offset-4 hover:underline"
            >
              {t("serviceOwned.openService")}
            </Link>
          </CardContent>
        </Card>
      ) : (
        <DangerZone title={t("dangerZoneTitle")} description={t("dangerZoneSubtitle")}>
          <DangerZoneRow
            title={t("revokeSectionTitle")}
            description={t("revokeSubtitle")}
            action={
              revoked ? (
                <span className="text-muted-foreground text-[12px]">{t("revokedAlready")}</span>
              ) : (
                <Button
                  variant="outline"
                  onClick={() => setConfirmRevoke(true)}
                  disabled={revoking}
                >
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
      )}

      <FormDialog
        open={duplicateOpen}
        onOpenChange={(o) => (duplicating ? null : setDuplicateOpen(o))}
        title={t("duplicateDialogTitle")}
        description={t("duplicateDialogBody")}
        onSubmit={onDuplicate}
        submitLabel={duplicating ? t("duplicating") : t("duplicateButton")}
        submitting={duplicating}
        submitDisabled={copyName.trim().length === 0}
      >
        <div className="grid gap-1.5">
          <Label htmlFor="duplicate-name">{t("duplicateNameLabel")}</Label>
          <Input
            id="duplicate-name"
            value={copyName}
            onChange={(e) => setCopyName(e.target.value)}
            autoFocus
          />
        </div>
      </FormDialog>

      <ConfirmDialog
        open={confirmRotate}
        onOpenChange={setConfirmRotate}
        title={t("rotateSectionTitle")}
        description={
          service && channelMode === "managed_integration"
            ? t("serviceOwned.rotateManagedConfirm")
            : t("rotateConfirm")
        }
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
