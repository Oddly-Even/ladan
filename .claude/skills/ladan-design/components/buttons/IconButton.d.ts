import React from "react";

export interface IconButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  /** Icon node (15px SVG). */
  icon: React.ReactNode;
  /** Required for accessibility — icon-only buttons must be labelled. */
  "aria-label": string;
}

/** Square 30px icon-only button (close, edit, overflow menu). */
export function IconButton(props: IconButtonProps): JSX.Element;
