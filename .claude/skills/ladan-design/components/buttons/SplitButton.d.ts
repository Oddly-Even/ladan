import React from "react";

export interface SplitButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  /** Leading icon on the primary half. */
  icon?: React.ReactNode;
  /** Caret/chevron node for the menu half. */
  caret: React.ReactNode;
  /** Fired when the caret half is clicked (open the preset menu). */
  onCaretClick?: () => void;
  children?: React.ReactNode;
}

/** Primary action + caret menu (e.g. "Ny åtkomst ▾"). */
export function SplitButton(props: SplitButtonProps): JSX.Element;
