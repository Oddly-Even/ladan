import React from "react";

/**
 * EmptyState — the three explicit states a list/panel can be in.
 * `empty` (no data yet → primary next action), `no-results` (filter/search
 * returned nothing → "Rensa filter"), `error` (load failed → retry).
 * Never a bare "—" or "0".
 */
export function EmptyState({ icon = null, title, description, action = null, note = null }) {
  return (
    <div className="bigempty">
      {icon && <div className="bigempty__ico">{icon}</div>}
      <h4>{title}</h4>
      {description && <p>{description}</p>}
      {action && <div className="bigempty__cta">{action}</div>}
      {note && (
        <div className="bigempty__note" style={{ marginTop: 10 }}>
          {note}
        </div>
      )}
    </div>
  );
}
