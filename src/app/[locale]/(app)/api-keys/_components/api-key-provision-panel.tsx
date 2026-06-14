"use client";

import { useCallback, useState } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import {
  AlertTriangle,
  Check,
  ChevronRight,
  ExternalLink,
  Loader2,
  Plug,
  RefreshCw,
  Sparkles,
  Trash2,
} from "lucide-react";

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
  getProvisionBindingDetailAction,
  provisionGrantToTargetAction,
  syncGrantProvisioningAction,
  unprovisionGrantFromTargetAction,
} from "@/app/actions/provisioning";
import { rotateApiKeyAction } from "@/app/actions/api-keys";
import { ProvisionTargetFields, type ProvisionTarget } from "./provision-target-fields";
import { stashBearer } from "./bearer-handoff";

type BindingDetail = NonNullable<Awaited<ReturnType<typeof getProvisionBindingDetailAction>>>;

type Binding = {
  targetType: "openwebui" | "eneo";
  connectionId: string;
  targetRef: string;
  /** Human-readable target (e.g. the Eneo space name); falls back to the id. */
  label: string;
} | null;

/**
 * Grant-detail "Provision" surface: bind this grant to a chat-integration target
 * (an OpenWebUI model or an Eneo space) so it can use the grant's knowledge, or
 * tear an existing binding down. The same picker (`ProvisionTargetFields`) backs
 * the creation-wizard step, so both entry points behave identically.
 */
export function ApiKeyProvisionPanel({
  apiKeyId,
  binding,
  revoked,
  hasIntegration,
  stale,
}: {
  apiKeyId: string;
  binding: Binding;
  /** A revoked grant can't be provisioned until its token is regenerated (rotate clears the revoke). */
  revoked: boolean;
  /**
   * Whether any chat integration (OpenWebUI or Eneo) is configured. `true` ⇒ the
   * panel shows the provision controls and the page gives it prime placement.
   * `false` ⇒ the panel becomes a feature-promo CTA pointing to the integrations page.
   */
  hasIntegration: boolean;
  /**
   * Whether the grant has been edited since it was last pushed to its target —
   * the downstream model/space is out of date. Shows a "sync changes" nudge.
   */
  stale: boolean;
}) {
  const t = useTranslations("ApiKeys.provision");
  const router = useRouter();

  const [open, setOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [target, setTarget] = useState<ProvisionTarget | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [reactivating, setReactivating] = useState(false);
  const [detailOpen, setDetailOpen] = useState(false);
  const [detail, setDetail] = useState<BindingDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  const onTargetChange = useCallback((next: ProvisionTarget | null) => setTarget(next), []);

  // Lazily load the live binding detail (reads the model back from OpenWebUI) so
  // the operator can verify exactly what's provisioned and reach its settings.
  async function openDetail() {
    setDetailOpen(true);
    if (detail || loadingDetail) return;
    setLoadingDetail(true);
    try {
      setDetail(await getProvisionBindingDetailAction(apiKeyId));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("errors.detailFailed"));
      setDetailOpen(false);
    } finally {
      setLoadingDetail(false);
    }
  }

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

  async function sync() {
    setSyncing(true);
    try {
      await syncGrantProvisioningAction(apiKeyId);
      toast.success(t("toast.synced"));
      setDetail(null);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("errors.syncFailed"));
    } finally {
      setSyncing(false);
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
  if (!hasIntegration) {
    return (
      <div className="border-border bg-card grid gap-3 rounded-lg border p-4">
        <div className="flex items-center gap-2">
          <Sparkles className="text-brand size-4" />
          <h3 className="text-sm font-medium">{t("promoTitle")}</h3>
        </div>
        <p className="text-muted-foreground text-[13px] leading-snug">{t("promoBody")}</p>
        <div>
          <Link href="/integrations" className={buttonVariants({ variant: "outline", size: "sm" })}>
            <Plug className="size-4" />
            {t("promoCta")}
          </Link>
        </div>
      </div>
    );
  }

  // When bound, name the actual integration (Eneo/OpenWebUI); otherwise stay
  // neutral — the operator may have either configured.
  const title = binding
    ? t("titleNamed", { name: t(`integration.${binding.targetType}`) })
    : t("title");

  return (
    <div className="border-border bg-card grid gap-3 rounded-lg border p-4">
      <div className="flex items-center gap-2">
        <Plug className="text-muted-foreground size-4" />
        <h3 className="text-sm font-medium">{title}</h3>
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
        <div className="grid gap-3">
          {stale ? (
            <div className="border-warning/40 bg-warning/10 flex flex-wrap items-center justify-between gap-3 rounded-md border p-3">
              <div className="flex min-w-0 items-start gap-2">
                <AlertTriangle className="text-warning-foreground mt-0.5 size-4 shrink-0" />
                <div className="grid gap-0.5">
                  <span className="text-warning-foreground text-[13px] font-medium">
                    {t("staleTitle")}
                  </span>
                  <span className="text-muted-foreground text-xs leading-snug">
                    {t("staleBody")}
                  </span>
                </div>
              </div>
              <Button type="button" size="sm" disabled={syncing} onClick={sync}>
                {syncing ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <RefreshCw className="size-4" />
                )}
                {syncing ? t("syncing") : t("sync")}
              </Button>
            </div>
          ) : null}
          <div className="border-border flex items-center justify-between gap-3 rounded-md border p-3">
            {/* OpenWebUI offers a live detail view (model read-back); Eneo has none,
              so its row is static — never open the OWUI-only detail dialog for it. */}
            {binding.targetType === "openwebui" ? (
              <button
                type="button"
                onClick={openDetail}
                className="focus-visible:ring-brand-ring -m-1 grid min-w-0 gap-0.5 rounded-md p-1 text-left transition-opacity hover:opacity-70 focus-visible:ring-[3px] focus-visible:outline-none"
              >
                <div className="flex items-center gap-2">
                  <Badge variant="soft" className="font-mono text-[10px]">
                    {t(`integration.${binding.targetType}`)}
                  </Badge>
                  <span className="truncate text-sm font-medium">{binding.label}</span>
                  <ChevronRight className="text-muted-foreground size-4 shrink-0" />
                </div>
                <span className="text-muted-foreground text-xs">{t("boundToClick")}</span>
              </button>
            ) : (
              <div className="grid min-w-0 gap-0.5">
                <div className="flex items-center gap-2">
                  <Badge variant="soft" className="font-mono text-[10px]">
                    {t(`integration.${binding.targetType}`)}
                  </Badge>
                  <span className="truncate text-sm font-medium">{binding.label}</span>
                </div>
                <span className="text-muted-foreground text-xs">{t("boundToStatic")}</span>
              </div>
            )}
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
          <ProvisionTargetFields onChange={onTargetChange} apiKeyId={apiKeyId} />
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

      <Dialog open={detailOpen} onOpenChange={setDetailOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t("detailTitle")}</DialogTitle>
          </DialogHeader>
          {loadingDetail || !detail ? (
            <div className="text-muted-foreground flex items-center gap-2 py-6 text-sm">
              <Loader2 className="size-4 animate-spin" /> {t("detailLoading")}
            </div>
          ) : (
            <div className="grid gap-3 text-sm">
              {detail.modelMissing ? (
                <div className="border-warning/40 bg-warning/10 text-warning-foreground flex items-start gap-2 rounded-md border p-3 text-[13px]">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                  <span>{t("detailModelMissing")}</span>
                </div>
              ) : null}
              <DetailRow label={t("detailConnection")}>{detail.connectionLabel}</DetailRow>
              <DetailRow label={t("detailModel")}>
                <span className="font-medium">{detail.modelName ?? detail.modelId}</span>
                <span className="text-muted-foreground ml-1.5 font-mono text-[11px]">
                  {detail.modelId}
                </span>
              </DetailRow>
              {detail.baseModelId ? (
                <DetailRow label={t("detailBaseModel")}>{detail.baseModelId}</DetailRow>
              ) : null}
              <DetailRow label={t("detailFileUpload")}>
                {detail.fileUploadBound ? t("detailOn") : t("detailOff")}
              </DetailRow>
              <div className="grid gap-1.5">
                <span className="text-muted-foreground text-[11px]">{t("detailEndpoints")}</span>
                <div className="grid gap-1">
                  {detail.endpoints.map((e) => (
                    <div
                      key={e.slug}
                      className="border-border flex items-center justify-between gap-2 rounded-md border px-2.5 py-1.5"
                    >
                      <span className="truncate font-medium">{e.name}</span>
                      <Badge
                        variant={e.present ? "soft" : "warning"}
                        className="shrink-0 gap-1 text-[10px]"
                      >
                        {e.present ? (
                          <Check className="size-3" />
                        ) : (
                          <AlertTriangle className="size-3" />
                        )}
                        {e.present ? t("detailEndpointPresent") : t("detailEndpointAbsent")}
                      </Badge>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
          <DialogFooter className="sm:justify-between">
            {detail?.baseUrl ? (
              <a
                href={`${detail.baseUrl.replace(/\/+$/, "")}/workspace/models`}
                target="_blank"
                rel="noopener noreferrer"
                className={buttonVariants({ variant: "outline", size: "sm" })}
              >
                <ExternalLink className="size-4" />
                {t("openInOpenWebUi")}
              </a>
            ) : (
              <span />
            )}
            <Button type="button" variant="ghost" onClick={() => setDetailOpen(false)}>
              {t("close")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function DetailRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-0.5">
      <span className="text-muted-foreground text-[11px]">{label}</span>
      <div className="min-w-0">{children}</div>
    </div>
  );
}
