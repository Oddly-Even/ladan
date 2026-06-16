import React from "react";

export interface FilterChipProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  /** Active filter — brand-tinted, shows `value` + a clear ✕. */
  active?: boolean;
  /** The dashed "+ Fler" overflow chip. */
  add?: boolean;
  /** Filter name (e.g. "Status"). */
  label?: React.ReactNode;
  /** Selected value shown when active (e.g. "Aktiv"). */
  value?: React.ReactNode;
  /** Trailing caret node for inactive chips. */
  caret?: React.ReactNode;
  /** Clears just this filter. */
  onClear?: (e: React.MouseEvent) => void;
}

/** Filter pill for the scalable filter row (inactive caret / active value+✕ / "+ Fler"). */
export function FilterChip(props: FilterChipProps): JSX.Element;
