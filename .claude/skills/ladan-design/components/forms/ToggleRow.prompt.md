A checkable capability row with title + description — the building block of the Behörighet / Verktyg toggle lists.

```jsx
<div className="togglelist">
  <ToggleRow on title="search_knowledge" description="Rankad sökning över korpusen." />
  <ToggleRow title="deep_retrieve" description="Flerstegs hämtning för svåra frågor." />
  <ToggleRow disabled title="Insyn" description="Kräver minst en funktion ovan." />
</div>
```

- Each toggle is optimistic. A toggle with an unmet dependency is **disabled with a reason string** and auto-enables when met.
- Privileged (admin) toggles live under a danger `Callout` and require Confirm to enable.
