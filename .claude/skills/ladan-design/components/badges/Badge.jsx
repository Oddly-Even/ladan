import React from "react";

/** Badge — small monospace pill. `soft` = brand-tinted, `neutral` = quiet. */
export function Badge({ variant = "soft", className = "", children, ...rest }) {
  return (
    <span className={["badge", `badge--${variant}`, className].filter(Boolean).join(" ")} {...rest}>
      {children}
    </span>
  );
}
