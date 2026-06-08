"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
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
import { deleteMcpServerAction } from "@/app/actions/mcp-servers";

/**
 * Delete an OpenWebUI connection. When provisioned endpoints still reference the
 * connection, deletion is blocked at the data layer — those tools would break.
 * Rather than disabling the button with a dead tooltip, we open a confirm dialog
 * that lists the blocking endpoints and lets the operator remove them together
 * with the connection in one step. When the connection is paired, the dialog also
 * offers to clear what Ladan installed in OpenWebUI (an unpair) before deleting,
 * so the Ladan record and the OpenWebUI-side resources go together.
 */
export function DeleteConnectionButton({
  id,
  label,
  endpoints,
  paired,
}: {
  id: string;
  label: string;
  endpoints: { slug: string; name: string }[];
  /** Whether the connection is paired (has OpenWebUI-side resources to clear). */
  paired: boolean;
}) {
  const t = useTranslations("OpenWebUI.connection");
  const tc = useTranslations("Common");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [clearResources, setClearResources] = useState(true);
  const [pending, startTransition] = useTransition();

  const hasEndpoints = endpoints.length > 0;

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
        // Endpoints next: the connection delete is blocked while any remain.
        for (const e of endpoints) await deleteMcpServerAction(e.slug);
        await deleteOpenWebUiConnectionAction(id);
        toast.success(
          hasEndpoints
            ? t("toastEndpointsDeleted", { count: endpoints.length })
            : t("toastDeleted"),
        );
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
            <DialogDescription>
              {hasEndpoints
                ? t("deleteWithEndpoints", { label, count: endpoints.length })
                : t("deleteConfirm", { label })}
            </DialogDescription>
          </DialogHeader>

          {hasEndpoints ? (
            <div className="grid gap-2">
              <div className="text-muted-foreground text-[11px] font-medium tracking-wide uppercase">
                {t("deleteEndpointsListLabel")}
              </div>
              <ul className="grid gap-1.5">
                {endpoints.map((e) => (
                  <li
                    key={e.slug}
                    className="border-border flex items-center gap-2 rounded-lg border px-3 py-2 text-[13px]"
                  >
                    <span className="font-medium">{e.name}</span>
                    <Badge variant="soft" className="font-mono text-[10px]">
                      /mcp/{e.slug}
                    </Badge>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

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
              {hasEndpoints
                ? t("deleteWithEndpointsConfirmButton", { count: endpoints.length })
                : t("deleteConfirmButton")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
