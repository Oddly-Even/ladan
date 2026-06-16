import React from "react";

export interface ScopeChipProps extends React.HTMLAttributes<HTMLSpanElement> {
  /** Render the muted "+N" overflow chip instead of a brand-tinted scope chip. */
  more?: boolean;
  children?: React.ReactNode;
}

/** Knowledge-space / scope token; cap at 2 + a `more` overflow chip. */
export function ScopeChip(props: ScopeChipProps): JSX.Element;
