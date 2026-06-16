import React from "react";

export interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  /** Field label rendered above the control. */
  label?: string;
  /** Helper text below the control. */
  hint?: string;
}

/** Labelled text input with a brand focus ring. */
export function Input(props: InputProps): JSX.Element;
