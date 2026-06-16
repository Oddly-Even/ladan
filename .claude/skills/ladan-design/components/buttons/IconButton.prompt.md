Square, bordered, icon-only button (30px) for compact actions — close, edit (pencil), row overflow (`…`), copy.

```jsx
<IconButton aria-label="Stäng" icon={<XIcon />} />
<IconButton aria-label="Byt namn" icon={<PencilIcon />} />
```

- Always pass `aria-label` — icon-only controls must be labelled.
- For the topbar use `PillButton`; for in-table copy affordances use `CopyField`/`CopyButton` patterns instead.
