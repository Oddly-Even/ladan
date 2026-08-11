"use client";

/**
 * Per-channel ⋯ menu on the service page. Sync, rotate, unpublish, and detach
 * live here — never as top-level buttons — with their guards visible inline.
 * Sync is managed-integration only (re-push the recorded destination, the
 * remedy for a drifted channel; direct MCP is inbound-only and has nothing to
 * push). Rotate is direct-MCP only (the reveal hands the operator the new key
 * one time, the promise the destination step makes); unpublish is the active-channel verb
 * (tear down downstream provisioning, revoke the dedicated grant, remove the
 * channel); detach only cleans up an already revoked channel link and never
 * touches the grant.
 */
import { useState } from "react";
import { useRouter } from "@/i18n/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { CloudOff, MoreHorizontal, RefreshCw, Stethoscope, Unlink } from "lucide-react";

import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  detachServiceChannelAction,
  retryServiceChannelAction as syncServiceChannel,
  rotateServiceChannelAction,
  unpublishServiceChannelAction,
} from "@/app/actions/services";
import type { ServiceChannelMode } from "@/lib/schemas/service";
import { CredentialRevealDialog, type RevealedCredential } from "./credential-reveal-dialog";
import { ChannelDiagnosisDialog } from "./channel-diagnosis-dialog";

export function ChannelRowMenu({
  slug,
  apiKeyId,
  channelLabel,
  mode,
  active,
  endpoints,
}: {
  slug: string;
  apiKeyId: string;
  channelLabel: string;
  mode: ServiceChannelMode;
  active: boolean;
  /** The service's api_key MCP endpoints — shown again in the rotate reveal. */
  endpoints: { slug: string; name: string; mcpUrl: string }[];
}) {
  const t = useTranslations("Services.detail");
  const router = useRouter();
  const [confirmDetach, setConfirmDetach] = useState(false);
  const [diagnosisOpen, setDiagnosisOpen] = useState(false);
  const [confirmUnpublish, setConfirmUnpublish] = useState(false);
  const [confirmRotate, setConfirmRotate] = useState(false);
  const [credential, setCredential] = useState<RevealedCredential | null>(null);
  const [busy, setBusy] = useState(false);

  // Re-push the recorded destination. Idempotent and non-destructive, so it
  // needs no confirmation — it is the remedy for a drifted channel and the
  // "just make it match" verb when the operator is unsure.
  async function onSync() {
    setBusy(true);
    try {
      const detail = await syncServiceChannel(slug, apiKeyId);
      const channel = detail.channels.find((c) => c.apiKeyId === apiKeyId);
      if (channel?.lastOperationError) {
        toast.error(t("publication.retryFailed"), { description: channel.lastOperationError });
      } else {
        toast.success(t("publication.retrySucceeded"));
      }
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastErrorFallback"));
    } finally {
      setBusy(false);
    }
  }

  async function onRotate() {
    setBusy(true);
    try {
      const result = await rotateServiceChannelAction(slug, apiKeyId);
      if (result.cleartext) {
        setCredential({ cleartext: result.cleartext, endpoints });
      }
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastErrorFallback"));
    } finally {
      setBusy(false);
    }
  }

  async function onDetach() {
    setBusy(true);
    try {
      await detachServiceChannelAction(slug, apiKeyId);
      toast.success(t("toastChannelDetached"));
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastErrorFallback"));
    } finally {
      setBusy(false);
    }
  }

  async function onUnpublish() {
    setBusy(true);
    try {
      await unpublishServiceChannelAction(slug, apiKeyId);
      toast.success(t("toastChannelUnpublished"));
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastErrorFallback"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t("channelMenuAria", { label: channelLabel })}
            >
              <MoreHorizontal />
            </Button>
          }
        />
        <DropdownMenuContent align="end" className="w-72">
          <DropdownMenuItem
            disabled={busy}
            onClick={() => setDiagnosisOpen(true)}
            className="items-start gap-2.5 px-2.5 py-2 whitespace-normal"
          >
            <Stethoscope aria-hidden className="mt-0.5 size-4" />
            <span className="grid gap-0.5">
              <span className="text-[14px] leading-tight font-medium">{t("diagnoseChannel")}</span>
              <span className="text-muted-foreground text-[12px] leading-snug">
                {t("diagnoseChannelHint")}
              </span>
            </span>
          </DropdownMenuItem>
          {mode === "managed_integration" ? (
            <DropdownMenuItem
              disabled={busy || !active}
              onClick={() => void onSync()}
              className="items-start gap-2.5 px-2.5 py-2 whitespace-normal"
            >
              <RefreshCw aria-hidden className="mt-0.5 size-4" />
              <span className="grid gap-0.5">
                <span className="text-[14px] leading-tight font-medium">{t("syncChannel")}</span>
                <span className="text-muted-foreground text-[12px] leading-snug">
                  {t("syncChannelHint")}
                </span>
              </span>
            </DropdownMenuItem>
          ) : null}
          {mode === "direct_mcp" ? (
            <DropdownMenuItem
              disabled={busy || !active}
              onClick={() => setConfirmRotate(true)}
              className="items-start gap-2.5 px-2.5 py-2 whitespace-normal"
            >
              <RefreshCw aria-hidden className="mt-0.5 size-4" />
              <span className="grid gap-0.5">
                <span className="text-[14px] leading-tight font-medium">{t("rotateChannel")}</span>
                <span className="text-muted-foreground text-[12px] leading-snug">
                  {t("rotateChannelHint")}
                </span>
              </span>
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem
            disabled={busy || !active}
            variant="destructive"
            onClick={() => setConfirmUnpublish(true)}
            className="items-start gap-2.5 px-2.5 py-2 whitespace-normal"
          >
            <CloudOff aria-hidden className="mt-0.5 size-4" />
            <span className="grid gap-0.5">
              <span className="text-[14px] leading-tight font-medium">{t("unpublishChannel")}</span>
              <span className="text-muted-foreground text-[12px] leading-snug">
                {active ? t("unpublishChannelHint") : t("unpublishChannelBlocked")}
              </span>
            </span>
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={busy || active}
            variant="destructive"
            onClick={() => setConfirmDetach(true)}
            className="items-start gap-2.5 px-2.5 py-2 whitespace-normal"
          >
            <Unlink aria-hidden className="mt-0.5 size-4" />
            <span className="grid gap-0.5">
              <span className="text-[14px] leading-tight font-medium">{t("detachChannel")}</span>
              <span className="text-muted-foreground text-[12px] leading-snug">
                {active ? t("detachChannelBlocked") : t("detachChannelHint")}
              </span>
            </span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ChannelDiagnosisDialog
        slug={slug}
        apiKeyId={apiKeyId}
        open={diagnosisOpen}
        onOpenChange={setDiagnosisOpen}
      />
      <ConfirmDialog
        open={confirmUnpublish}
        onOpenChange={setConfirmUnpublish}
        title={t("unpublishChannelConfirmTitle", { label: channelLabel })}
        description={t("unpublishChannelConfirmBody")}
        confirmLabel={t("unpublishChannelConfirm")}
        cancelLabel={t("cancel")}
        onConfirm={onUnpublish}
      />
      <ConfirmDialog
        open={confirmDetach}
        onOpenChange={setConfirmDetach}
        title={t("detachChannelConfirmTitle", { label: channelLabel })}
        description={t("detachChannelConfirmBody")}
        confirmLabel={t("detachChannelConfirm")}
        cancelLabel={t("cancel")}
        onConfirm={onDetach}
      />
      <ConfirmDialog
        open={confirmRotate}
        onOpenChange={setConfirmRotate}
        title={t("rotateChannelConfirmTitle", { label: channelLabel })}
        description={t("rotateChannelConfirmBody")}
        confirmLabel={t("rotateChannelConfirm")}
        cancelLabel={t("cancel")}
        onConfirm={onRotate}
      />
      <CredentialRevealDialog
        credential={credential}
        variant="rotated"
        onDone={() => setCredential(null)}
      />
    </>
  );
}
