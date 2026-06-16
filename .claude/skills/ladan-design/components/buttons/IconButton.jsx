import React from "react";

/**
 * IconButton — square, bordered, icon-only control (30px).
 * Always pass an aria-label.
 */
export function IconButton({ icon, className = "", ...rest }) {
  return (
    <button className={["iconbtn", className].filter(Boolean).join(" ")} {...rest}>
      {icon}
    </button>
  );
}
