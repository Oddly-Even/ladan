Search input for filter toolbars. Grows to fill the row (`flex: 1 1 260px`) so it never collapses next to filter chips.

```jsx
<div className="toolbar">
  <SearchField placeholder="Sök åtkomst eller token…" />
  <button className="chipbtn">
    Gruppera <b>Kunskapsyta</b>
  </button>
</div>
```

- Debounce ~200ms and write to `?q=`. On empty results show the `no-results` EmptyState with "Rensa sök".
