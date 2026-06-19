"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/form-dialog";
import { deleteProviderCredentialAction } from "@/app/actions/providers";

/**
 * Delete-provider control shown in the provider card header. Disabled with
 * an explanatory tooltip while any embedding or chat model is still
 * registered under the credential — the FK on those tables has no cascade,
 * so deletion is only safe once the models are gone.
 */
export function DeleteProviderButton({
  id,
  label,
  embeddingModelCount,
  completionModelCount,
  rerankModelCount = 0,
  transcriptionModelCount = 0,
}: {
  id: string;
  label: string;
  embeddingModelCount: number;
  completionModelCount: number;
  rerankModelCount?: number;
  transcriptionModelCount?: number;
}) {
  const t = useTranslations("Providers.credential");
  const tCommon = useTranslations("Common");
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [, startTransition] = useTransition();

  const parts: string[] = [];
  if (embeddingModelCount > 0) parts.push(t("embeddingModelCount", { count: embeddingModelCount }));
  if (completionModelCount > 0) parts.push(t("chatModelCount", { count: completionModelCount }));
  if (rerankModelCount > 0) parts.push(t("rerankModelCount", { count: rerankModelCount }));
  if (transcriptionModelCount > 0)
    parts.push(t("transcriptionModelCount", { count: transcriptionModelCount }));
  const inUse = parts.length > 0;
  const title = inUse ? t("deleteInUse", { parts: parts.join(" + ") }) : t("deleteTooltip");

  function doDelete() {
    if (busy || inUse) return;
    setConfirmOpen(false);
    setBusy(true);
    startTransition(async () => {
      try {
        await deleteProviderCredentialAction(id);
        toast.success(t("toastDeleted"));
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("toastDeleteFailed"));
      } finally {
        setBusy(false);
      }
    });
  }

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={title}
        title={title}
        onClick={() => setConfirmOpen(true)}
        disabled={busy || inUse}
      >
        <Trash2 className="size-4" />
      </Button>
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={t("deleteTooltip")}
        description={t("deleteConfirm", { label })}
        confirmLabel={tCommon("delete")}
        onConfirm={doDelete}
        pending={busy}
        destructive
      />
    </>
  );
}
