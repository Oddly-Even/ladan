Floating selection toolbar — appears (sticky, centered near the bottom) when ≥1 DataTable row is selected.

```jsx
<BulkActionBar count={3} onClear={clearSelection}>
  <BulkAction icon={<TagIcon />}>Tagga</BulkAction>
  <BulkAction icon={<PauseIcon />}>Spärra</BulkAction>
  <BulkAction icon={<TrashIcon />} danger>
    Ta bort
  </BulkAction>
</BulkActionBar>
```

- Each action is a **fan-out** over selected ids with a single progress affordance; success toast "N uppdaterade", partial "N av M – K misslyckades" + retry on the failed subset.
- Optimistic where safe (Tagga); **Confirm** destructive (Ta bort, Spärra). Permission-gate actions by hiding, not disabling. `X`/`Esc` clears.
