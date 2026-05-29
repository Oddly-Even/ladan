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
  children: React.ReactNode;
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
        <form onSubmit={onSubmit} className="grid gap-4">
          {children}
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
