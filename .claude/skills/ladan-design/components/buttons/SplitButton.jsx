import React from "react";

/**
 * SplitButton — a primary action plus a caret that opens a menu of
 * presets/variants. Used for "Ny åtkomst ▾".
 */
export function SplitButton({ icon = null, caret, onCaretClick, children, ...rest }) {
  return (
    <div className="split-btn">
      <button className="btn btn--primary" {...rest}>
        {icon}
        {children}
      </button>
      <button className="split-btn__caret" aria-label="Fler alternativ" onClick={onCaretClick}>
        {caret}
      </button>
    </div>
  );
}
