import React from "react";

const Check = () => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="3"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M20 6 9 17l-5-5" />
  </svg>
);

/** Checkbox — square 16px box. Supports checked + indeterminate. */
export function Checkbox({ checked = false, indeterminate = false, className = "", ...rest }) {
  const cls = ["cbox", checked ? "is-on" : "", indeterminate ? "is-indeterminate" : "", className]
    .filter(Boolean)
    .join(" ");
  return (
    <span
      role="checkbox"
      aria-checked={indeterminate ? "mixed" : checked}
      className={cls}
      {...rest}
    >
      {checked && !indeterminate && <Check />}
    </span>
  );
}
