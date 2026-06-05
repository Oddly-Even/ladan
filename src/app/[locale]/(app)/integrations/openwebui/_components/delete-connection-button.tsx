"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { deleteOpenWebUiConnectionAction } from "@/app/actions/openwebui";

/**
 * Delete an OpenWebUI connection. Disabled with an explanatory tooltip while a
 * provisioned MCP server still references it — those tools would break, so the
 * operator removes the server first.
 */
export function DeleteConnectionButton({
  id,
  label,
  serverCount,
}: {
  id: string;
  label: string;
  serverCount: number;
}) {
  const t = useTranslations("OpenWebUI.connection");
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [, startTransition] = useTransition();

  const inUse = serverCount > 0;
  const title = inUse ? t("deleteInUse", { count: serverCount }) : t("deleteTooltip");

  function onClick() {
    if (busy || inUse) return;
    if (!confirm(t("deleteConfirm", { label }))) return;
    setBusy(true);
    startTransition(async () => {
      try {
        await deleteOpenWebUiConnectionAction(id);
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
      disabled={busy || inUse}
    >
      <Trash2 className="size-4" />
    </Button>
  );
}
