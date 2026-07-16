"use client";

/**
 * Per-channel ⋯ menu on the service page. Detach lives here — never as a
 * top-level button — with its guard visible inline: while the grant is active
 * the item is disabled and says why (revoke/unpublish first), and the confirm
 * copy makes clear the grant itself is untouched ("remove channel" must never
 * read as "revoke credential").
 */
import { useState } from "react";
import { useRouter } from "@/i18n/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { MoreHorizontal, Unlink } from "lucide-react";

import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { detachServiceChannelAction } from "@/app/actions/services";

export function ChannelRowMenu({
  slug,
  apiKeyId,
  channelLabel,
  active,
}: {
  slug: string;
  apiKeyId: string;
  channelLabel: string;
  active: boolean;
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
            disabled={busy || active}
            variant="destructive"
            onClick={() => setConfirmOpen(true)}
            className="items-start gap-2.5 px-2.5 py-2 whitespace-normal"
          >
            <Unlink aria-hidden className="mt-0.5 size-4" />
            <span className="grid gap-0.5">
              <span className="text-[13.5px] leading-tight font-medium">{t("detachChannel")}</span>
              <span className="text-muted-foreground text-[12px] leading-snug">
                {active ? t("detachChannelBlocked") : t("detachChannelHint")}
              </span>
            </span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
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
