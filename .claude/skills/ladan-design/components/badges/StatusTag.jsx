import React from "react";

const PILL = { positive: "ok", warning: "attn", negative: "err", neutral: "off", done: "done" };

/**
 * StatusTag — one status scale for the whole console.
 * `pill` (default) renders the dotted pill tag; `inline` renders the quiet
 * dot+label used inside table rows.
 */
export function StatusTag({
  status = "neutral",
  display = "pill",
  children,
  className = "",
  ...rest
}) {
  if (display === "inline") {
    const mod = status === "positive" ? "stat--active" : "stat--paused";
    return (
      <span className={["stat", mod, className].filter(Boolean).join(" ")} {...rest}>
        <span className="dot" />
        {children}
      </span>
    );
  }
  return (
    <span
      className={["tag", `tag--${PILL[status] || "off"}`, className].filter(Boolean).join(" ")}
      {...rest}
    >
      <span className="dot" />
      {children}
    </span>
  );
}
