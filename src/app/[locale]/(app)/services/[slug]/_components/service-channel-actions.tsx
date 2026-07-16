"use client";

/**
 * Detach a channel from the service. The grant is untouched — the confirm copy
 * says so, since "remove channel" must never read as "revoke credential".
 */
import { useState } from "react";
import { useRouter } from "@/i18n/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { detachServiceChannelAction } from "@/app/actions/services";

export function DetachChannelButton({
  slug,
  apiKeyId,
  channelLabel,
}: {
  slug: string;
  apiKeyId: string;
  channelLabel: string;
}) {
  const t = useTranslations("Services.detail");
  const router = useRouter();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);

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

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={busy}
        onClick={() => setConfirmOpen(true)}
      >
        {t("detachChannel")}
      </Button>
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={t("detachChannelConfirmTitle", { label: channelLabel })}
        description={t("detachChannelConfirmBody")}
        confirmLabel={t("detachChannelConfirm")}
        cancelLabel={t("cancel")}
        onConfirm={onDetach}
      />
    </>
  );
}
