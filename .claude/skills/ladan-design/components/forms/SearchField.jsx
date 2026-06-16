import React from "react";

const SearchIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
    <circle cx="11" cy="11" r="7" />
    <path d="m21 21-4.3-4.3" />
  </svg>
);

/** SearchField — flex-growing search input with a leading magnifier. */
export function SearchField({ placeholder = "Sök…", className = "", ...rest }) {
  return (
    <div className={["search", className].filter(Boolean).join(" ")}>
      <SearchIcon />
      <input type="search" placeholder={placeholder} {...rest} />
    </div>
  );
}
