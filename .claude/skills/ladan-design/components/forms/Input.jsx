import React from "react";

/** Input — labelled text field with optional hint. Brand focus ring. */
export function Input({ label, hint, id, className = "", ...rest }) {
  const inputId = id || (label ? `in-${label.replace(/\s+/g, "-").toLowerCase()}` : undefined);
  return (
    <div className="field">
      {label && <label htmlFor={inputId}>{label}</label>}
      <input id={inputId} className={["input", className].filter(Boolean).join(" ")} {...rest} />
      {hint && <div className="fieldhint">{hint}</div>}
    </div>
  );
}
