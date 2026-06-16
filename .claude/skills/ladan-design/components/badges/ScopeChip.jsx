import React from "react";

/**
 * ScopeChip — a knowledge-space / scope token. Use `more` for the capped
 * "+N" overflow chip.
 */
export function ScopeChip({ more = false, className = "", children, ...rest }) {
  return (
    <span
      className={["chip", more ? "chip--more" : "chip--scope", className].filter(Boolean).join(" ")}
      {...rest}
    >
      {children}
    </span>
  );
}
