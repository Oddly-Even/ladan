import React from "react";

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  /** Visual style. `primary` = warm near-black fill; `ghost` = bordered secondary; `danger` = destructive. Brand red is never a fill. */
  variant?: "primary" | "ghost" | "danger";
  /** Control height. */
  size?: "sm" | "md" | "lg";
  /** Leading icon node (15px SVG). */
  icon?: React.ReactNode;
  /** Trailing icon node (e.g. caret / arrow). */
  iconRight?: React.ReactNode;
  /** Optional keyboard-shortcut hint rendered as a kbd chip. */
  kbd?: string;
  children?: React.ReactNode;
}

/**
 * Text button. One primary per surface; everything else ghost.
 * @startingPoint section="Buttons" subtitle="Primary / ghost / danger, three sizes" viewport="700x180"
 */
export function Button(props: ButtonProps): JSX.Element;
