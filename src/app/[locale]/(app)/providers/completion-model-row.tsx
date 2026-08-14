"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { MoreHorizontal, Pencil, Sparkles, Star, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { useFormatter } from "next-intl";

import { formatCost } from "@/lib/format";
import type { ModelCostView } from "./model-row";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ConfirmDialog } from "@/components/ui/form-dialog";
import { TableCell, TableRow } from "@/components/ui/table";
import {
  deleteCompletionModelAction,
  setCompletionModelDefaultAction,
  setCompletionModelHelperDefaultAction,
} from "@/app/actions/providers";
import {
  EditCompletionModelDialog,
  type EditableCompletionModel,
} from "./edit-completion-model-dialog";

export type CompletionModelUsageView = { serviceCount: number };

/**
 * One row in a provider's completion-model table. Whole row opens the edit
 * dialog (display name + pricing). The trash button removes the model when
 * no MCP tool references it; otherwise it stays disabled with a tooltip
 * naming the consumer count. Leading icons toggle deployment-wide defaults
 * only when this row is not already active; active states are shown as badges.
 */
export function CompletionModelRow({
  model,
  usage,
  cost,
  providerLabel,
}: {
  model: EditableCompletionModel & { isDefault: boolean; isHelperDefault: boolean };
  usage: CompletionModelUsageView;
  cost: ModelCostView;
  /** Active credential label. */
  providerLabel: string;
}) {
  const t = useTranslations("Providers.completion.row");
  const tCommon = useTranslations("Common");
  const format = useFormatter();
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const inUse = usage.serviceCount > 0;
  const deleteDisabledTitle = inUse
    ? t("deleteInUse", { count: usage.serviceCount })
    : t("deleteTooltip");

  function doDelete() {
    if (busy || inUse) return;
    setConfirmOpen(false);
    setBusy(true);
    startTransition(async () => {
      try {
        await deleteCompletionModelAction(model.id);
        toast.success(t("toastDeleted"));
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("toastDeleteFailed"));
      } finally {
        setBusy(false);
      }
    });
  }

  function onToggleDefault(e: React.MouseEvent) {
    e.stopPropagation();
    if (busy || model.isDefault) return;
    setBusy(true);
    startTransition(async () => {
      try {
        await setCompletionModelDefaultAction(model.id);
        toast.success(t("toastSetDefault", { name: model.name }));
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("toastSetDefaultFailed"));
      } finally {
        setBusy(false);
      }
    });
  }

  function onToggleHelperDefault(e: React.MouseEvent) {
    e.stopPropagation();
    if (busy || model.isHelperDefault) return;
    setBusy(true);
    startTransition(async () => {
      try {
        await setCompletionModelHelperDefaultAction(model.id);
        toast.success(t("toastSetHelperDefault", { name: model.name }));
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("toastSetHelperDefaultFailed"));
      } finally {
        setBusy(false);
      }
    });
  }

  return (
    <>
      <TableRow>
        <TableCell className="px-4">
          <div className="flex items-center gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="truncate text-[14px] font-semibold tracking-[-0.01em]">
                  {model.name}
                </span>
                {model.isDefault ? (
                  <Badge variant="soft" className="shrink-0 text-[10px] tracking-wide uppercase">
                    {t("defaultBadge")}
                  </Badge>
                ) : null}
                {model.isHelperDefault ? (
                  <Badge variant="outline" className="shrink-0 text-[10px] tracking-wide uppercase">
                    {t("helperDefaultBadge")}
                  </Badge>
                ) : null}
              </div>
              {model.modelName !== model.name ? (
                <div className="text-muted-foreground truncate font-mono text-[11px]">
                  {model.modelName}
                </div>
              ) : null}
            </div>
          </div>
        </TableCell>
        <TableCell className="truncate text-[12px]">{providerLabel}</TableCell>
        <TableCell className="text-muted-foreground text-right font-mono text-[12px]">
          {cost ? formatCost(cost.costTotal, cost.currency, format) : "—"}
        </TableCell>
        <TableCell className="pr-4 text-right">
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="bg-surface-2 text-muted-foreground ring-foreground/10 hover:text-foreground ring-1"
                  aria-label={t("actions")}
                  onClick={(e) => e.stopPropagation()}
                >
                  <MoreHorizontal className="size-4" />
                </Button>
              }
            />
            {/* Portaled, but React events bubble through the component tree —
                stop here so a menu click never opens the row's edit dialog. */}
            <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
              <DropdownMenuItem onClick={() => setOpen(true)}>
                <Pencil />
                {tCommon("edit")}
              </DropdownMenuItem>
              {!model.isDefault ? (
                <DropdownMenuItem disabled={busy} onClick={onToggleDefault}>
                  <Star />
                  {t("setDefault")}
                </DropdownMenuItem>
              ) : null}
              {!model.isHelperDefault ? (
                <DropdownMenuItem disabled={busy} onClick={onToggleHelperDefault}>
                  <Sparkles />
                  {t("setHelperDefault")}
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuSeparator />
              {inUse ? (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      // Not `disabled`: that kills the hover tooltip below.
                      <DropdownMenuItem
                        variant="destructive"
                        aria-disabled
                        className="opacity-50"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <Trash2 />
                        {t("deleteTooltip")}
                      </DropdownMenuItem>
                    }
                  />
                  <TooltipContent side="left">{deleteDisabledTitle}</TooltipContent>
                </Tooltip>
              ) : (
                <DropdownMenuItem
                  variant="destructive"
                  disabled={busy}
                  onClick={() => setConfirmOpen(true)}
                >
                  <Trash2 />
                  {t("deleteTooltip")}
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </TableCell>
      </TableRow>
      <EditCompletionModelDialog model={model} open={open} onOpenChange={setOpen} />
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={t("deleteTooltip")}
        description={t("deleteConfirm", { name: model.name })}
        confirmLabel={tCommon("delete")}
        onConfirm={doDelete}
        pending={busy}
        destructive
      />
    </>
  );
}
