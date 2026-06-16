Underline tab bar for detail pages. Active tab gets the foreground color + a 2px Falu-oxide underline.

```jsx
<Tabs
  value={tab}
  onChange={setTab}
  tabs={[
    { id: "anslut", label: "Anslut" },
    { id: "behorighet", label: "Behörighet" },
    { id: "verktyg", label: "Verktyg", count: 8 },
    { id: "installningar", label: "Inställningar" },
  ]}
/>
```

- Write the active tab to `?tab=` so it's deep-linkable. Counts (where live) render as neutral badges.
