import React from "react";

export interface ToggleRowProps extends React.HTMLAttributes<HTMLDivElement> {
  on?: boolean;
  /** Dim + block; pass a reason in `description` (e.g. unmet dependency). */
  disabled?: boolean;
  title: React.ReactNode;
  description?: React.ReactNode;
  /** Optional trailing badge node next to the title. */
  badge?: React.ReactNode;
}

/** Checkable capability row (Behörighet / Verktyg toggle lists). */
export function ToggleRow(props: ToggleRowProps): JSX.Element;
