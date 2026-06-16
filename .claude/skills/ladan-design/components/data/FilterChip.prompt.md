Filter pill for the filter row that scales to any number of filters.

```jsx
<div className="filterbar">
  <span className="filterbar__lbl">
    <FilterIcon /> Filter
  </span>
  <FilterChip active label="Status" value="Aktiv" onClear={clearStatus} />
  <FilterChip label="Källa" caret={<ChevronDownIcon />} />
  <FilterChip add label="+ Fler" />
  <span className="filter-clear" onClick={clearAll}>
    Rensa
  </span>
</div>
```

- **Inactive** = caret (opens a popover of options). **Active** = brand-tinted `Label: value` + ✕ to clear just that one. **add** = dashed "+ Fler" for rarely-used filters.
- Write active filters to the URL (`?status=active`) so state is shareable/reloadable. Keep a live count line below ("7 åtkomster · 1 filter aktivt").
