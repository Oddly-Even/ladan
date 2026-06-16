import React from "react";

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  /** `soft` = brand-tinted (Anpassad, AI); `neutral` = quiet surface chip. */
  variant?: "soft" | "neutral";
  children?: React.ReactNode;
}

/** Small monospace label pill. */
export function Badge(props: BadgeProps): JSX.Element;
