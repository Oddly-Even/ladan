import React from "react";

/** Tabs — underline tab bar for detail pages. Deep-link via ?tab=. */
export function Tabs({ tabs, value, onChange, className = "" }) {
  return (
    <div className={["tabbar", className].filter(Boolean).join(" ")} role="tablist">
      {tabs.map((t) => {
        const id = typeof t === "string" ? t : t.id;
        const label = typeof t === "string" ? t : t.label;
        const count = typeof t === "string" ? null : t.count;
        return (
          <button
            key={id}
            role="tab"
            aria-selected={value === id}
            className={["tab", value === id ? "is-active" : ""].filter(Boolean).join(" ")}
            onClick={() => onChange && onChange(id)}
          >
            {label}
            {count != null && (
              <span className="badge badge--neutral" style={{ marginLeft: 7 }}>
                {count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
