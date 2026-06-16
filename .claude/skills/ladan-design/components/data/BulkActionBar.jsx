import React from "react";

const X = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
    <path d="M18 6 6 18M6 6l12 12" />
  </svg>
);

/**
 * BulkActionBar — floating pill that appears when ≥1 row is selected.
 * Shows the live count, a clear ✕, then a divider and the fan-out actions.
 */
export function BulkActionBar({ count, onClear, children, className = "", ...rest }) {
  return (
    <div className={["bulkbar", className].filter(Boolean).join(" ")} role="toolbar" {...rest}>
      <span className="bulkbar__count">{count} valda</span>
      <button className="bulkbar__x" aria-label="Avmarkera" onClick={onClear}>
        <X />
      </button>
      <span className="bulkbar__sep" />
      {children}
    </div>
  );
}

/** A single action inside the BulkActionBar. */
export function BulkAction({ icon = null, danger = false, children, ...rest }) {
  return (
    <button
      className={["bulkact", danger ? "bulkact--danger" : ""].filter(Boolean).join(" ")}
      {...rest}
    >
      {icon}
      {children}
    </button>
  );
}
