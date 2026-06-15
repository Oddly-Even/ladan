"use client";

/**
 * Generic bulk-action bar for list views. A list passes the current page-scoped
 * selection (the same `selectedIds` it gives `<DataTable selection>`) plus a set
 * of `BulkAction` descriptors; the bar owns the floating toolbar, the optional
 * pre-run picker (tag / collection), the confirm dialog, the pending state, and
 * the success / partial / failed toasts. Each `run` is just a bulk server action
 * that fans the selection out over the existing single-item commands — so the
 * bar is fully resource-agnostic.
 */
import * as React from "react";
import { X } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/form-dialog";
import type { BulkResult } from "@/lib/commands/bulk";

export type { BulkResult };

export type BulkAction = {
  id: string;
  label: string;
  icon?: React.ReactNode;
  variant?: "default" | "outline" | "ghost";
  destructive?: boolean;
  /** When set, the bar shows a confirm dialog before running. */
  confirm?: { title: React.ReactNode; body?: React.ReactNode; confirmLabel: string };
  /**
   * When set, the bar renders this picker first (e.g. "which tag", "which
   * collection") and threads the chosen `target` into `run`.
   */
  picker?: (args: {
    open: boolean;
    onCancel: () => void;
    onPick: (target: string) => void;
  }) => React.ReactNode;
  run: (ids: string[], target?: string) => Promise<BulkResult>;
};

type Active = { action: BulkAction; phase: "picker" | "confirm"; target?: string };

export function BulkActionBar({
  selectedIds,
  actions,
  onClear,
  onDone,
  className,
  totalCount,
  onSelectAll,
}: {
  selectedIds: string[];
  actions: BulkAction[];
  onClear: () => void;
  /** Called after any run that produced at least one success (e.g. router.refresh()). */
  onDone?: () => void;
  className?: string;
  /**
   * Total rows that match the current filter across all pages. When given
   * (with `onSelectAll`) and it exceeds the current selection, the bar offers a
   * "select all N" affordance — the header checkbox only covers the visible page.
   */
  totalCount?: number;
  onSelectAll?: () => void;
}) {
  const t = useTranslations("BulkActions");
  const [active, setActive] = React.useState<Active | null>(null);
  const [pending, setPending] = React.useState(false);

  const count = selectedIds.length;
  if (count === 0) return null;

  async function execute(action: BulkAction, target?: string) {
    setPending(true);
    try {
      const result = await action.run(selectedIds, target);
      const ok = result.succeeded.length;
      const fail = result.failed.length;
      if (fail === 0) {
        toast.success(t("toastSuccess", { count: ok }));
      } else if (ok === 0) {
        toast.error(t("toastFailed"), { description: result.failed[0]?.error });
      } else {
        toast.error(t("toastPartial", { succeeded: ok, total: ok + fail }), {
          description: result.failed[0]?.error,
        });
      }
      if (ok > 0) {
        onClear();
        onDone?.();
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastFailed"));
    } finally {
      setPending(false);
      setActive(null);
    }
  }

  function onActionClick(action: BulkAction) {
    if (action.picker) setActive({ action, phase: "picker" });
    else if (action.confirm) setActive({ action, phase: "confirm" });
    else void execute(action);
  }

  function onPick(target: string) {
    const action = active?.action;
    if (!action) return;
    if (action.confirm) setActive({ action, phase: "confirm", target });
    else void execute(action, target);
  }

  return (
    <>
      <div className={cn("sticky bottom-5 z-20 flex justify-center", className)}>
        <div className="bg-popover text-popover-foreground border-border-strong shadow-pop pointer-events-auto flex items-center gap-0.5 rounded-full border py-1.5 pr-2 pl-4">
          <span className="text-foreground px-1 text-[13px] font-semibold tabular-nums">
            {t("selectedCount", { count })}
          </span>
          {onSelectAll && totalCount !== undefined && count < totalCount ? (
            <Button variant="ghost" size="sm" onClick={onSelectAll} disabled={pending}>
              {t("selectAllMatching", { count: totalCount })}
            </Button>
          ) : null}
          <Button
            variant="ghost"
            size="icon-sm"
            className="rounded-full"
            onClick={onClear}
            disabled={pending}
            aria-label={t("clearSelection")}
          >
            <X />
          </Button>
          <div className="bg-border mx-1 h-5 w-px" />
          {actions.map((action) => (
            <Button
              key={action.id}
              variant={action.variant ?? "ghost"}
              size="sm"
              className={cn(action.destructive && "text-destructive hover:text-destructive")}
              onClick={() => onActionClick(action)}
              disabled={pending}
            >
              {action.icon}
              {action.label}
            </Button>
          ))}
        </div>
      </div>

      {active?.phase === "picker"
        ? active.action.picker?.({
            open: true,
            onCancel: () => setActive(null),
            onPick,
          })
        : null}

      {active?.phase === "confirm" && active.action.confirm ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open) setActive(null);
          }}
          title={active.action.confirm.title}
          description={active.action.confirm.body}
          destructive={active.action.destructive}
          pending={pending}
          confirmLabel={active.action.confirm.confirmLabel}
          onConfirm={() => void execute(active.action, active.target)}
        />
      ) : null}
    </>
  );
}
