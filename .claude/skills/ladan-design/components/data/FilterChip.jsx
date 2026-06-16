import React from "react";

const X = () => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.4"
    strokeLinecap="round"
  >
    <path d="M18 6 6 18M6 6l12 12" />
  </svg>
);

/**
 * FilterChip — a filter pill. `active` shows "Label: value" + a clear ✕;
 * `add` is the dashed "+ Fler" overflow chip; otherwise it's an inactive
 * chip with a trailing caret.
 */
export function FilterChip({
  active = false,
  add = false,
  label,
  value,
  caret = null,
  onClear,
  className = "",
  children,
  ...rest
}) {
  const cls = ["chipbtn", active ? "chipbtn--active" : "", add ? "chipbtn--add" : "", className]
    .filter(Boolean)
    .join(" ");
  return (
    <button className={cls} {...rest}>
      {children || label}
      {active && value != null && <b>{value}</b>}
      {active ? (
        <span className="chipbtn__x" onClick={onClear} role="button" aria-label="Rensa filter">
          <X />
        </span>
      ) : (
        caret
      )}
    </button>
  );
}
