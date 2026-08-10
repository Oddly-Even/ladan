"use client";

/**
 * GitHub-style in-place confirmation: the action button is REPLACED by a
 * short prompt plus cancel/confirm buttons in the same spot. No second
 * modal, no popup — the pattern for confirmations triggered from inside an
 * open dialog.
 */
import { useState } from "react";

import { Button } from "@/components/ui/button";

type ButtonProps = React.ComponentProps<typeof Button>;

export function InlineConfirm({
  label,
  prompt,
  confirmLabel,
  cancelLabel,
  onConfirm,
  variant = "outline",
  size = "sm",
  destructive = false,
  disabled = false,
  title,
  buttonClassName,
}: {
  /** Trigger button content (icon + text). */
  label: React.ReactNode;
  /** Short question shown next to the confirm/cancel pair. */
  prompt: string;
  confirmLabel: React.ReactNode;
  cancelLabel: string;
  onConfirm: () => void;
  variant?: ButtonProps["variant"];
  size?: ButtonProps["size"];
  destructive?: boolean;
  disabled?: boolean;
  /** Tooltip on the trigger button (e.g. the action's reasoning). */
  title?: string;
  /** Extra classes for the trigger button only (e.g. pill radius). */
  buttonClassName?: string;
}) {
  const [confirming, setConfirming] = useState(false);

  if (!confirming) {
    return (
      <Button
        type="button"
        variant={variant}
        size={size}
        disabled={disabled}
        title={title}
        className={buttonClassName}
        onClick={() => setConfirming(true)}
      >
        {label}
      </Button>
    );
  }

  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <span role="status" className="text-muted-foreground text-xs">
        {prompt}
      </span>
      <Button type="button" variant="ghost" size={size} onClick={() => setConfirming(false)}>
        {cancelLabel}
      </Button>
      <Button
        type="button"
        variant={destructive ? "destructive" : "default"}
        size={size}
        disabled={disabled}
        onClick={() => {
          setConfirming(false);
          onConfirm();
        }}
      >
        {confirmLabel}
      </Button>
    </div>
  );
}
