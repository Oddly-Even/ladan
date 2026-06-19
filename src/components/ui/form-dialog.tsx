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

/**
 * The form innards of a dialog: a scrollable field area + a full-width,
 * bottom-pinned `DialogFooter` (ghost Cancel left, primary/destructive submit
 * right). Owns NO Dialog wrapper or header, so it drops into any shell — the
 * single-form `FormDialog` below, or a custom shell like a tabbed "add X"
 * dialog where each tab hosts its own `DialogForm`. Standardizing on this is
 * what stops dialog forms from drifting (inset vs. full-width footers, body
 * that scrolls past the footer, etc.).
 *
 * The host must give it a bounded height to scroll against: be a grid row
 * (`grid-rows-[auto_minmax(0,1fr)]` on the content, this in the `1fr` row) or
 * otherwise constrain height — `h-full min-h-0` lets it fill either way.
 */
export function DialogForm({
  onSubmit,
  submitLabel,
  cancelLabel,
  onCancel,
  submitting = false,
  submitDisabled = false,
  destructive = false,
  className,
  children,
}: {
  onSubmit: (e: React.FormEvent) => void;
  submitLabel: React.ReactNode;
  cancelLabel?: React.ReactNode;
  /** Pressed Cancel. In `FormDialog` this closes the dialog; a custom shell
   *  passes its own close handler. */
  onCancel: () => void;
  submitting?: boolean;
  submitDisabled?: boolean;
  destructive?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  const tCommon = useTranslations("Common");
  return (
    <form
      onSubmit={onSubmit}
      className={cn("grid h-full min-h-0 grid-rows-[minmax(0,1fr)_auto] gap-4", className)}
    >
      {/* Scrolls only when the whole dialog can't fit; header + footer stay
          pinned. `-mx-1 px-1` keeps focus rings off the scroll edge,
          `overflow-x-hidden` + `-my-2 py-2` absorb off-edge hit-area pseudos
          (Switch/Checkbox) so a form that visually fits never shows a
          scrollbar. */}
      <div className="-mx-1 -my-2 grid min-h-0 content-start gap-4 overflow-x-hidden overflow-y-auto px-1 py-2">
        {children}
      </div>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onCancel} disabled={submitting}>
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
  );
}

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
        <DialogForm
          onSubmit={onSubmit}
          submitLabel={submitLabel}
          cancelLabel={cancelLabel}
          onCancel={() => onOpenChange(false)}
          submitting={submitting}
          submitDisabled={submitDisabled}
          destructive={destructive}
        >
          {children}
        </DialogForm>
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
