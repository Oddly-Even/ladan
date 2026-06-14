"use client";

import { useCallback, useState } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { Plug, RefreshCw, Sparkles, Trash2 } from "lucide-react";

import { Link, useRouter } from "@/i18n/navigation";
import { Button, buttonVariants } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  provisionGrantToTargetAction,
  unprovisionGrantFromTargetAction,
} from "@/app/actions/provisioning";
import { rotateApiKeyAction } from "@/app/actions/api-keys";
import { ProvisionTargetFields, type OwuiProvisionTarget } from "./provision-target-fields";
import { stashBearer } from "./bearer-handoff";

type Binding = {
  targetType: "openwebui" | "eneo";
  connectionId: string;
  targetRef: string;
} | null;

/**
 * Grant-detail "Provision" surface: bind this grant to a chat-integration target
 * (an OpenWebUI model) so the model can use the grant's knowledge, or tear an
 * existing binding down. The same picker (`ProvisionTargetFields`) backs the
 * creation-wizard step, so both entry points behave identically.
 */
export function ApiKeyProvisionPanel({
  apiKeyId,
  binding,
  revoked,
  integrationName,
}: {
  apiKeyId: string;
  binding: Binding;
  /** A revoked grant can't be provisioned until its token is regenerated (rotate clears the revoke). */
  revoked: boolean;
  /**
   * Display name of the configured chat integration (e.g. "OpenWebUI"). Present ⇒
   * a live integration exists, so the panel shows the provision controls and the
   * page gives it prime placement. Absent ⇒ no integration configured, so the
   * panel becomes a feature-promo CTA pointing to the integrations page.
   */
  integrationName?: string;
}) {
  const t = useTranslations("ApiKeys.provision");
  const router = useRouter();

  const [open, setOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [target, setTarget] = useState<OwuiProvisionTarget | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [reactivating, setReactivating] = useState(false);

  const onTargetChange = useCallback((next: OwuiProvisionTarget | null) => setTarget(next), []);

  async function reactivate() {
    setReactivating(true);
    try {
      const rotated = await rotateApiKeyAction(apiKeyId);
      stashBearer(apiKeyId, rotated.cleartext);
      toast.success(t("toast.reactivated"));
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("errors.reactivateFailed"));
    } finally {
      setReactivating(false);
    }
  }

  async function provision() {
    if (!target) return;
    setSubmitting(true);
    try {
      await provisionGrantToTargetAction({ apiKeyId, target });
      toast.success(t("toast.provisioned"));
      setOpen(false);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("errors.provisionFailed"));
    } finally {
      setSubmitting(false);
    }
  }

  async function unprovision() {
    setSubmitting(true);
    try {
      await unprovisionGrantFromTargetAction({ apiKeyId });
      toast.success(t("toast.unprovisioned"));
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("errors.unprovisionFailed"));
    } finally {
      setSubmitting(false);
    }
  }

  // No integration configured → promote the feature instead of an inert picker.
  if (!integrationName) {
    return (
      <div className="border-border bg-card grid gap-3 rounded-lg border p-4">
        <div className="flex items-center gap-2">
          <Sparkles className="text-brand size-4" />
          <h3 className="text-sm font-medium">{t("promoTitle")}</h3>
        </div>
        <p className="text-muted-foreground text-[13px] leading-snug">{t("promoBody")}</p>
        <div>
          <Link
            href="/integrations/openwebui"
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            <Plug className="size-4" />
            {t("promoCta")}
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="border-border bg-card grid gap-3 rounded-lg border p-4">
      <div className="flex items-center gap-2">
        <Plug className="text-muted-foreground size-4" />
        <h3 className="text-sm font-medium">{t("titleNamed", { name: integrationName })}</h3>
      </div>
      <p className="text-muted-foreground text-[13px] leading-snug">{t("description")}</p>

      {revoked ? (
        <div className="border-border grid gap-3 rounded-md border border-dashed p-3">
          <p className="text-muted-foreground text-[13px] leading-snug">{t("revokedNotice")}</p>
          <div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={reactivating}
              onClick={reactivate}
            >
              <RefreshCw className="size-4" />
              {reactivating ? t("regenerating") : t("regenerateToken")}
            </Button>
          </div>
        </div>
      ) : binding ? (
        <div className="border-border flex items-center justify-between gap-3 rounded-md border p-3">
          <div className="grid min-w-0 gap-0.5">
            <div className="flex items-center gap-2">
              <Badge variant="soft" className="font-mono text-[10px]">
                {t(`integration.${binding.targetType}`)}
              </Badge>
              <span className="truncate text-sm font-medium">{binding.targetRef}</span>
            </div>
            <span className="text-muted-foreground text-xs">{t("boundTo")}</span>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={submitting}
            onClick={() => setConfirmOpen(true)}
          >
            <Trash2 className="size-4" />
            {t("unprovision")}
          </Button>
        </div>
      ) : (
        <div>
          <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
            {t("provisionButton")}
          </Button>
        </div>
      )}

      <Dialog open={open} onOpenChange={(o) => (submitting ? null : setOpen(o))}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t("dialogTitle")}</DialogTitle>
          </DialogHeader>
          <ProvisionTargetFields onChange={onTargetChange} />
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={() => setOpen(false)}
              disabled={submitting}
            >
              {t("cancel")}
            </Button>
            <Button type="button" onClick={provision} disabled={!target || submitting}>
              {submitting ? t("provisioning") : t("provisionButton")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={t("unprovisionConfirmTitle")}
        description={t("unprovisionConfirmBody")}
        confirmLabel={t("unprovision")}
        cancelLabel={t("cancel")}
        onConfirm={unprovision}
      />
    </div>
  );
}
