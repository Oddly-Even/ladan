import React from "react";

export interface KpiCardProps {
  /** 16px leading icon. */
  icon?: React.ReactNode;
  /** Monospace uppercase eyebrow. */
  label: React.ReactNode;
  /** Big display number (38px). */
  value: React.ReactNode;
  /** Optional unit appended to the number. */
  unit?: React.ReactNode;
  /** Sub-line pushed to the card's bottom. */
  sub?: React.ReactNode;
  /** Intentional zero/empty state — dims the number. */
  empty?: boolean;
}

/**
 * Dashboard KPI tile.
 * @startingPoint section="Data" subtitle="KPI tile with intentional zero state" viewport="700x180"
 */
export function KpiCard(props: KpiCardProps): JSX.Element;
