import React from "react";

/** Callout — `danger` (privileged actions) or `info` (preconditions). */
export function Callout({ variant = "info", icon = null, lead, children }) {
  return (
    <div className={`callout callout--${variant}`}>
      {lead && (
        <div className="callout__lead">
          {icon}
          {lead}
        </div>
      )}
      {children && <p>{children}</p>}
    </div>
  );
}
