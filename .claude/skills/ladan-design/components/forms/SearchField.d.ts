import React from "react";

export interface SearchFieldProps extends React.InputHTMLAttributes<HTMLInputElement> {
  placeholder?: string;
}

/** Search input with leading magnifier; grows to fill the toolbar row. */
export function SearchField(props: SearchFieldProps): JSX.Element;
