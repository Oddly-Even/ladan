import React from "react";

/**
 * KpiCard — eyebrow + big display number + sub-line. Use `empty` for an
 * intentional zero state (dimmed number), never a bare dash.
 */
export function KpiCard({ icon = null, label, value, unit = null, sub = null, empty = false }) {
  return (
    <div className={["kpi", empty ? "kpi--empty" : ""].filter(Boolean).join(" ")}>
      <div className="kpi__top">
        {icon && <span className="kpi__ico">{icon}</span>}
        <span className="kpi__label">{label}</span>
      </div>
      <div className="kpi__num tnum">
        {value}
        {unit && <span className="unit">{unit}</span>}
      </div>
      {sub && <div className="kpi__sub">{sub}</div>}
    </div>
  );
}
