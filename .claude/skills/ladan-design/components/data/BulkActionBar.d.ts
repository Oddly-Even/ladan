import React from "react";

export interface BulkActionBarProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Live selected-row count. */
  count: number;
  /** Clears the selection (also bound to Esc). */
  onClear?: () => void;
  /** `BulkAction` children. */
  children?: React.ReactNode;
}

export interface BulkActionProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  icon?: React.ReactNode;
  /** Destructive styling (Ta bort, Spärra). */
  danger?: boolean;
  children?: React.ReactNode;
}

/** Floating selection toolbar; appears when selection ≥ 1. */
export function BulkActionBar(props: BulkActionBarProps): JSX.Element;
/** A single fan-out action inside the bar. */
export function BulkAction(props: BulkActionProps): JSX.Element;
