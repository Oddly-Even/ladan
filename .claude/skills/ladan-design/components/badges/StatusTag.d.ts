import React from "react";

export interface StatusTagProps extends React.HTMLAttributes<HTMLSpanElement> {
  /** The single console status scale. Extend the enum, never add per-screen colors. */
  status?: "positive" | "warning" | "negative" | "neutral" | "done";
  /** `pill` = dotted status pill; `inline` = quiet dot+label for table cells. */
  display?: "pill" | "inline";
  children?: React.ReactNode;
}

/**
 * Presentational status indicator. Maps a status enum → token + dot.
 * @startingPoint section="Badges" subtitle="One status scale, pill + inline" viewport="700x120"
 */
export function StatusTag(props: StatusTagProps): JSX.Element;
