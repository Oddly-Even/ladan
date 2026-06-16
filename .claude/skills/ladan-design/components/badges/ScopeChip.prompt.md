Brand-tinted monospace token for knowledge spaces / scopes shown in table cells.

```jsx
<div className="scopes">
  <ScopeChip>Bygglov</ScopeChip>
  <ScopeChip>Avfall</ScopeChip>
  <ScopeChip more>+3</ScopeChip>
</div>
```

- Cap at **2 chips + a `+N` overflow chip**; the `+N` must always be visible (never the thing that clips). Wrap them in a `.scopes` flex row (`flex-wrap; min-width:0`) so they wrap inside narrow columns instead of overflowing.
