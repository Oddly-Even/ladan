import React from "react";

const Warn = () => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M10.3 3.8 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.8a2 2 0 0 0-3.4 0Z" />
    <path d="M12 9v4M12 17h.01" />
  </svg>
);

/**
 * Alert — warning banner with a lead message, optional count chips, and a
 * trailing action link. Only render when actionable; dismissable per session.
 */
export function Alert({ title, chips = null, action = null }) {
  return (
    <div className="alert">
      <span className="alert__ico">
        <Warn />
      </span>
      <b>{title}</b>
      {chips && <div className="alert__chips">{chips}</div>}
      <span className="alert__sp" />
      {action}
    </div>
  );
}
