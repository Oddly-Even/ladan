import React from "react";

export interface AlertProps {
  title: React.ReactNode;
  /** Optional `.acard` count chips. */
  chips?: React.ReactNode;
  /** Trailing action link (`.alert__link`). */
  action?: React.ReactNode;
}

/** Warning banner (Översikt "Åtgärd"-banner). Render only when actionable. */
export function Alert(props: AlertProps): JSX.Element;
