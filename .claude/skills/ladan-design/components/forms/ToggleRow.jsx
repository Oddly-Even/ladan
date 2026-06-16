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

/**
 * ToggleRow — a checkable capability row with title + description.
 * Disabled rows show a reason and dim to 0.45 (unmet dependency).
 */
export function ToggleRow({
  on = false,
  disabled = false,
  title,
  description,
  badge = null,
  ...rest
}) {
  const cls = ["tgl", on ? "is-on" : "", disabled ? "is-disabled" : ""].filter(Boolean).join(" ");
  return (
    <div
      className={cls}
      role="checkbox"
      aria-checked={on}
      aria-disabled={disabled || undefined}
      {...rest}
    >
      <span className="tgl__ck">
        <Check />
      </span>
      <div className="tgl__b">
        <b>
          {title}
          {badge}
        </b>
        {description && <p>{description}</p>}
      </div>
    </div>
  );
}
