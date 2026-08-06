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
import { StatusBadge } from "@/components/ui/status-badge";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  getProvisionBindingDetailAction,
  getProvisionChangesAction,
  provisionGrantToTargetAction,
  syncGrantProvisioningAction,
  unprovisionGrantFromTargetAction,
} from "@/app/actions/provisioning";
import { rotateApiKeyAction } from "@/app/actions/api-keys";
import { DescriptionDiff } from "@/app/[locale]/(app)/mcp-servers/_components/description-diff";
import { ProvisionTargetFields, type ProvisionTarget } from "./provision-target-fields";
import { stashBearer } from "./bearer-handoff";

type BindingDetail = NonNullable<Awaited<ReturnType<typeof getProvisionBindingDetailAction>>>;
type ProvisionChanges = Awaited<ReturnType<typeof getProvisionChangesAction>>;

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
  // Reasons a provision / sync failed, surfaced inline (the normalized client
  // message, e.g. "Eneo at http://… is unreachable (connection refused)").
  const [provisionError, setProvisionError] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [reactivating, setReactivating] = useState(false);
  const [detailOpen, setDetailOpen] = useState(false);
  const [detail, setDetail] = useState<BindingDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [changesOpen, setChangesOpen] = useState(false);
  const [changes, setChanges] = useState<ProvisionChanges | null>(null);
  const [loadingChanges, setLoadingChanges] = useState(false);

  const onTargetChange = useCallback((next: ProvisionTarget | null) => setTarget(next), []);

  // Lazily diff the grant's current state against the snapshot recorded at the
  // last push, so the operator sees exactly what a re-sync would change.
  async function openChanges() {
    setChangesOpen(true);
    setLoadingChanges(true);
    try {
      setChanges(await getProvisionChangesAction(apiKeyId));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("errors.changesFailed"));
      setChangesOpen(false);
    } finally {
      setLoadingChanges(false);
    }
  }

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
    setProvisionError(null);
    try {
      await provisionGrantToTargetAction({ apiKeyId, target });
      toast.success(t("toast.provisioned"));
      setOpen(false);
      router.refresh();
    } catch (err) {
      setProvisionError(err instanceof Error ? err.message : t("errors.provisionFailed"));
    } finally {
      setSubmitting(false);
    }
  }

  async function sync() {
    setSyncing(true);
    setSyncError(null);
    try {
      await syncGrantProvisioningAction(apiKeyId);
      toast.success(t("toast.synced"));
      setDetail(null);
      setChanges(null);
      setChangesOpen(false);
      router.refresh();
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : t("errors.syncFailed"));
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
              <div className="flex items-center gap-2">
                <Button type="button" variant="ghost" size="sm" onClick={openChanges}>
                  {t("showChanges")}
                </Button>
                <Button type="button" size="sm" disabled={syncing} onClick={sync}>
                  {syncing ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    <RefreshCw className="size-4" />
                  )}
                  {syncing ? t("syncing") : t("sync")}
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex items-center gap-1.5">
              <StatusBadge tone="positive" indicator="check">
                {t("syncedBadge")}
              </StatusBadge>
              <span className="text-muted-foreground text-xs">{t("syncedHint")}</span>
            </div>
          )}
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
          {syncError ? (
            <Alert variant="destructive">
              <AlertTriangle />
              <AlertTitle>{t("errors.syncFailed")}</AlertTitle>
              <AlertDescription>{syncError}</AlertDescription>
            </Alert>
          ) : null}
        </div>
      ) : (
        <div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              setProvisionError(null);
              setOpen(true);
            }}
          >
            {t("provisionButton")}
          </Button>
        </div>
      )}

      <Dialog
        open={open}
        onOpenChange={(o) => {
          if (submitting) return;
          if (!o) setProvisionError(null);
          setOpen(o);
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t("dialogTitle")}</DialogTitle>
          </DialogHeader>
          <ProvisionTargetFields onChange={onTargetChange} apiKeyId={apiKeyId} />
          {provisionError ? (
            <Alert variant="destructive">
              <AlertTriangle />
              <AlertTitle>{t("errors.provisionFailed")}</AlertTitle>
              <AlertDescription>{provisionError}</AlertDescription>
            </Alert>
          ) : null}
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

      <Dialog open={changesOpen} onOpenChange={setChangesOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t("changes.title")}</DialogTitle>
          </DialogHeader>
          {loadingChanges || !changes ? (
            <div className="text-muted-foreground flex items-center gap-2 py-6 text-sm">
              <Loader2 className="size-4 animate-spin" /> {t("changes.loading")}
            </div>
          ) : changes.snapshotMissing ? (
            <div className="border-warning/40 bg-warning/10 text-warning-foreground flex items-start gap-2 rounded-md border p-3 text-[13px]">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" />
              <span>{t("changes.snapshotMissing")}</span>
            </div>
          ) : !changes.changes ? (
            <p className="text-muted-foreground py-4 text-sm">{t("changes.none")}</p>
          ) : (
            <div className="grid gap-3">
              <ChangeSection
                title={t("changes.sectionCollections")}
                added={changes.changes.collectionsAdded}
                removed={changes.changes.collectionsRemoved}
              />
              <ChangeSection
                title={t("changes.sectionTools")}
                added={changes.changes.toolsAdded}
                removed={changes.changes.toolsRemoved}
              />
              <ChangeSection
                title={t("changes.sectionChips")}
                added={changes.changes.chipsAdded}
                removed={changes.changes.chipsRemoved}
              />
              {changes.changes.steeringChanged ? (
                <DescriptionDiff
                  from={changes.changes.steeringBefore}
                  to={changes.changes.steeringAfter}
                  title={t("changes.sectionSteering")}
                  addedLabel={t("changes.added")}
                  removedLabel={t("changes.removed")}
                />
              ) : null}
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setChangesOpen(false)}>
              {t("close")}
            </Button>
            <Button type="button" disabled={syncing} onClick={sync}>
              {syncing ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <RefreshCw className="size-4" />
              )}
              {syncing ? t("syncing") : t("sync")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** One change group (endpoints / tools / chips): green added chips, red removed. */
function ChangeSection({
  title,
  added,
  removed,
}: {
  title: string;
  added: string[];
  removed: string[];
}) {
  if (added.length === 0 && removed.length === 0) return null;
  return (
    <div className="grid gap-1.5">
      <span className="text-muted-foreground text-[11px]">{title}</span>
      <div className="flex flex-wrap gap-1">
        {added.map((x) => (
          <Badge key={`a-${x}`} variant="success" className="text-[11px]">
            + {x}
          </Badge>
        ))}
        {removed.map((x) => (
          <Badge key={`r-${x}`} variant="destructive" className="text-[11px]">
            − {x}
          </Badge>
        ))}
      </div>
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
