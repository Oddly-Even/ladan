import React from "react";

const CopyIcon = () => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <rect x="9" y="9" width="11" height="11" rx="2" />
    <path d="M5 15V5a2 2 0 0 1 2-2h10" />
  </svg>
);

/**
 * CopyField — monospace value in a boxed row with a copy button.
 * One-time secrets: show the full value only right after creation, then mask.
 */
export function CopyField({ label, value, onCopy, className = "", ...rest }) {
  return (
    <div className={["copyfield", className].filter(Boolean).join(" ")} {...rest}>
      {label && <div className="eyelabel">{label}</div>}
      <div className="copyfield__box">
        <span className="copyfield__val">{value}</span>
        <button className="copybtn" aria-label="Kopiera" onClick={onCopy}>
          <CopyIcon />
        </button>
      </div>
    </div>
  );
}
