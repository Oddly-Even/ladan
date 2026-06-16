import React from "react";

export interface CheckboxProps extends React.HTMLAttributes<HTMLSpanElement> {
  checked?: boolean;
  /** Header "some selected" state — renders a dash. */
  indeterminate?: boolean;
}

/** 16px square checkbox; checked fills with primary, indeterminate shows a dash. */
export function Checkbox(props: CheckboxProps): JSX.Element;
