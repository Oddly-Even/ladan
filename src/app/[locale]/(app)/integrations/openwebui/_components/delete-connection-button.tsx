"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  deleteOpenWebUiConnectionAction,
  unpairOpenWebUiConnectionAction,
} from "@/app/actions/openwebui";

/**
 * Delete an OpenWebUI connection. When the connection is paired, the dialog
 * offers to clear what Ladan installed in OpenWebUI (an unpair) before
 * deleting, so the Ladan record and the OpenWebUI-side resources go together.
 */
export function DeleteConnectionButton({
  id,
  label,
  paired,
}: {
  id: string;
  label: string;
  /** Whether the connection is paired (has OpenWebUI-side resources to clear). */
  paired: boolean;
}) {
  const t = useTranslations("OpenWebUI.connection");
  const tc = useTranslations("Common");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [clearResources, setClearResources] = useState(true);
  const [pending, startTransition] = useTransition();

  function onConfirm() {
    startTransition(async () => {
      // Clear the OpenWebUI-side resources first when asked. If this fails (e.g.
      // OpenWebUI unreachable), stop before deleting — otherwise we'd orphan the
      // tool servers/bridge/key with no Ladan record left to retry the cleanup.
      if (paired && clearResources) {
        try {
          await unpairOpenWebUiConnectionAction(id);
        } catch (err) {
          toast.error(err instanceof Error ? err.message : t("toastClearFailed"));
          return;
        }
      }
      try {
        await deleteOpenWebUiConnectionAction(id);
        toast.success(t("toastDeleted"));
        setOpen(false);
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("toastDeleteFailed"));
      }
    });
  }

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={t("deleteTooltip")}
        title={t("deleteTooltip")}
        onClick={() => setOpen(true)}
      >
        <Trash2 className="size-4" />
      </Button>

      <Dialog open={open} onOpenChange={(o) => !pending && setOpen(o)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t("deleteTitle")}</DialogTitle>
            <DialogDescription>{t("deleteConfirm", { label })}</DialogDescription>
          </DialogHeader>

          {paired ? (
            <label className="border-border flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2.5 text-[13px]">
              <Checkbox
                checked={clearResources}
                onCheckedChange={(c) => setClearResources(c === true)}
                className="mt-0.5"
              />
              <span>
                <span className="font-medium">{t("deleteClearResourcesLabel")}</span>
                <span className="text-muted-foreground block text-xs">
                  {t("deleteClearResourcesHelp")}
                </span>
              </span>
            </label>
          ) : null}

          <DialogFooter>
            <Button variant="outline" disabled={pending} onClick={() => setOpen(false)}>
              {tc("cancel")}
            </Button>
            <Button variant="destructive" disabled={pending} onClick={onConfirm}>
              {t("deleteConfirmButton")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
