import React from "react";

/** SectionCard — bordered surface card with an optional icon + title head. */
export function SectionCard({ icon = null, title, action = null, className = "", children }) {
  return (
    <div className={["sectcard", className].filter(Boolean).join(" ")}>
      {(title || action) && (
        <div className="sectcard__head">
          {icon && <span className="lead-wrap">{icon}</span>}
          {title && <h3>{title}</h3>}
          <span className="sp" />
          {action}
        </div>
      )}
      {children}
    </div>
  );
}
