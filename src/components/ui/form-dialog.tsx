"use client";

import * as React from "react";
import { useTranslations } from "next-intl";

import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/**
 * Shared shells over the `Dialog` primitives so create/edit/confirm flows stop
 * re-implementing the same header + ghost-cancel/primary-action footer. These
 * are *structural* only — they don't own form state. Keep the field `useState`
 * + submit handler in the caller and pass `onSubmit`/`onConfirm` in.
 *
 * Footer convention (enforced here): ghost Cancel on the left, primary or
 * destructive action on the right. Cancel calls `onOpenChange(false)`, so the
 * caller's `onOpenChange` is where any reset-on-close belongs.
 */

type Shared = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: React.ReactNode;
  description?: React.ReactNode;
  /** Extra classes for the `DialogDescription` (e.g. `grid gap-2`). */
  descriptionClassName?: string;
  /** Extra classes for `DialogContent` (defaults to `sm:max-w-md`). */
  contentClassName?: string;
  cancelLabel?: React.ReactNode;
};

export function FormDialog({
  open,
  onOpenChange,
  title,
  description,
  descriptionClassName,
  contentClassName,
  icon,
  onSubmit,
  submitLabel,
  cancelLabel,
  submitting = false,
  submitDisabled = false,
  destructive = false,
  children,
}: Shared & {
  onSubmit: (e: React.FormEvent) => void;
  submitLabel: React.ReactNode;
  submitting?: boolean;
  /** Disable submit for validation reasons (combined with `submitting`). */
  submitDisabled?: boolean;
  destructive?: boolean;
  /** Optional leading media (e.g. a feature badge); shifts the title +
   *  description into a column beside it so the description aligns under the title. */
  icon?: React.ReactNode;
  children: React.ReactNode;
}) {
  const tCommon = useTranslations("Common");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={cn(
          "max-h-[calc(100dvh-4rem)] grid-rows-[auto_minmax(0,1fr)] sm:max-w-md",
          contentClassName,
        )}
      >
        <DialogHeader>
          {icon ? (
            <div className="flex items-start gap-3">
              <div className="shrink-0">{icon}</div>
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <DialogTitle>{title}</DialogTitle>
                {description != null ? (
                  <DialogDescription className={descriptionClassName}>
                    {description}
                  </DialogDescription>
                ) : null}
              </div>
            </div>
          ) : (
            <>
              <DialogTitle>{title}</DialogTitle>
              {description != null ? (
                <DialogDescription className={descriptionClassName}>
                  {description}
                </DialogDescription>
              ) : null}
            </>
          )}
        </DialogHeader>
        <form onSubmit={onSubmit} className="grid min-h-0 grid-rows-[minmax(0,1fr)_auto] gap-4">
          {/* The dialog is capped at the viewport (grid rows above let the form
              row shrink), so this body only scrolls when the WHOLE dialog can't
              fit — a form that fits never shows a scrollbar. Header + footer
              stay pinned. `-mx-1 px-1` keeps focus rings from clipping at the
              scroll edge. `overflow-x-hidden` stops a wide child or an off-edge
              hit-area pseudo (e.g. Switch's `after:-inset-x-3`) from forcing a
              horizontal scrollbar — a form should only ever scroll vertically.
              Vertically the hit-area pseudos can't be clipped away (this is the
              scroll axis), so `-my-2 py-2` absorbs them instead: a trailing
              Checkbox/Switch (`after:-inset-y-2`) lands inside the padding box
              rather than counting as overflow, which used to conjure a
              scrollbar on forms that visually fit. */}
          <div className="-mx-1 -my-2 grid min-h-0 content-start gap-4 overflow-x-hidden overflow-y-auto px-1 py-2">
            {children}
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={() => onOpenChange(false)}
              disabled={submitting}
            >
              {cancelLabel ?? tCommon("cancel")}
            </Button>
            <Button
              type="submit"
              variant={destructive ? "destructive" : "default"}
              disabled={submitting || submitDisabled}
            >
              {submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  descriptionClassName,
  contentClassName,
  cancelLabel,
  confirmLabel,
  onConfirm,
  pending = false,
  destructive = false,
  children,
}: Shared & {
  confirmLabel: React.ReactNode;
  onConfirm: () => void;
  pending?: boolean;
  destructive?: boolean;
  /** Optional content rendered between the header and footer. */
  children?: React.ReactNode;
}) {
  const tCommon = useTranslations("Common");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={cn("sm:max-w-md", contentClassName)}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description != null ? (
            <DialogDescription className={descriptionClassName}>{description}</DialogDescription>
          ) : null}
        </DialogHeader>
        {children}
        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            onClick={() => onOpenChange(false)}
            disabled={pending}
          >
            {cancelLabel ?? tCommon("cancel")}
          </Button>
          <Button
            type="button"
            variant={destructive ? "destructive" : "default"}
            onClick={onConfirm}
            disabled={pending}
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
