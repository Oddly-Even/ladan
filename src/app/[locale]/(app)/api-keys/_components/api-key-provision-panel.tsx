"use client";

import { useCallback, useState } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { Plug, Trash2 } from "lucide-react";

import { useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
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
import { ProvisionTargetFields, type OwuiProvisionTarget } from "./provision-target-fields";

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
}: {
  apiKeyId: string;
  binding: Binding;
}) {
  const t = useTranslations("ApiKeys.provision");
  const router = useRouter();

  const [open, setOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [target, setTarget] = useState<OwuiProvisionTarget | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const onTargetChange = useCallback((next: OwuiProvisionTarget | null) => setTarget(next), []);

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

  return (
    <div className="border-border bg-card grid gap-3 rounded-lg border p-4">
      <div className="flex items-center gap-2">
        <Plug className="text-muted-foreground size-4" />
        <h3 className="text-sm font-medium">{t("title")}</h3>
      </div>
      <p className="text-muted-foreground text-[13px] leading-snug">{t("description")}</p>

      {binding ? (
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
