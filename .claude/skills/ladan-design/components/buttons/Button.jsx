import React from "react";

/**
 * Button — the operator console's text button.
 * Primary is a warm near-black fill; ghost is the default secondary.
 * The brand oxide red is NEVER a button fill (it's wayfinding only).
 */
export function Button({
  variant = "ghost",
  size = "md",
  icon = null,
  iconRight = null,
  kbd = null,
  disabled = false,
  className = "",
  children,
  ...rest
}) {
  const cls = [
    "btn",
    `btn--${variant}`,
    size === "sm" ? "btn--sm" : size === "lg" ? "btn--lg" : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <button className={cls} disabled={disabled} {...rest}>
      {icon}
      {children}
      {iconRight}
      {kbd != null && <kbd>{kbd}</kbd>}
    </button>
  );
}
