"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { deleteEneoConnectionAction } from "@/app/actions/eneo";

/**
 * Delete an Eneo connection. Disabled with an explanatory tooltip while the
 * connection is still paired — deleting would orphan the registered Eneo MCP
 * servers and the callback key, so the operator unpairs first.
 */
export function DeleteConnectionButton({
  id,
  label,
  paired,
}: {
  id: string;
  label: string;
  paired: boolean;
}) {
  const t = useTranslations("Eneo.connection");
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [, startTransition] = useTransition();

  const title = paired ? t("deletePaired") : t("deleteTooltip");

  function onClick() {
    if (busy || paired) return;
    if (!confirm(t("deleteConfirm", { label }))) return;
    setBusy(true);
    startTransition(async () => {
      try {
        await deleteEneoConnectionAction(id);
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
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={title}
      title={title}
      onClick={onClick}
      disabled={busy || paired}
    >
      <Trash2 className="size-4" />
    </Button>
  );
}
