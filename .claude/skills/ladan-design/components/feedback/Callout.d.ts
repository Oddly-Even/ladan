import React from "react";

export interface CalloutProps {
  /** `danger` = privileged/destructive context; `info` = quiet precondition. */
  variant?: "danger" | "info";
  /** Lead icon node. */
  icon?: React.ReactNode;
  /** Bold lead line. */
  lead?: React.ReactNode;
  /** Body text (indented under the lead). */
  children?: React.ReactNode;
}

/** Inline callout box for warnings and preconditions. */
export function Callout(props: CalloutProps): JSX.Element;
