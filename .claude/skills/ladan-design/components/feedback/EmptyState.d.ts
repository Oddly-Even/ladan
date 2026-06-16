import React from "react";

export interface EmptyStateProps {
  /** 22px icon inside the rounded tile. */
  icon?: React.ReactNode;
  title: React.ReactNode;
  description?: React.ReactNode;
  /** Primary next action / retry / clear-filter button(s). */
  action?: React.ReactNode;
  /** Quiet note under the action. */
  note?: React.ReactNode;
}

/**
 * Guided empty state. Pick the variant by why it's empty:
 * no data yet · no matches for filter · load error.
 * @startingPoint section="Feedback" subtitle="Guided empty / no-results / error" viewport="700x300"
 */
export function EmptyState(props: EmptyStateProps): JSX.Element;
