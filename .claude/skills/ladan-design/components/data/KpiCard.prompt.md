Dashboard KPI tile: eyebrow + 38px display number + sub-line.

```jsx
<div className="statgrid">
  <KpiCard label="Åtkomster" value="7" sub="2 pausade" icon={<KeyIcon />} />
  <KpiCard label="Datakällor" value="14" unit="st" sub="3 kräver åtgärd" />
  <KpiCard label="Körningar OK" value="0" sub="inga senaste 24 h" empty />
</div>
```

- KPI numbers should link to their filtered list where one exists.
- **Zero is intentional:** use `empty` for "0 because nothing happened" (dimmed number + caption). Distinguish it from "— because not loaded" (render a skeleton instead). Never a bare dash.
