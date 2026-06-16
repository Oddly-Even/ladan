import React from "react";

export interface CopyFieldProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Monospace eyebrow label above the box. */
  label?: React.ReactNode;
  /** The value to display (and copy). */
  value: React.ReactNode;
  /** Copy handler — write to clipboard, then swap the icon to a check ~1.2s. */
  onCopy?: () => void;
}

/** Boxed monospace value + copy button (endpoint URLs, tokens, IDs). */
export function CopyField(props: CopyFieldProps): JSX.Element;
