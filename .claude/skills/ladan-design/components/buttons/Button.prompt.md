Text button for the operator console — use `primary` for the single most important action on a surface, `ghost` for everything else, `danger` for destructive actions.

```jsx
<Button variant="primary" icon={<PlusIcon />}>Ny åtkomst</Button>
<Button variant="ghost">Avbryt</Button>
<Button variant="ghost" kbd="E">Markera åtgärdad</Button>
<Button variant="danger" size="sm">Ta bort</Button>
```

- **variant** — `primary` (warm near-black fill, exactly one per view), `ghost` (bordered secondary), `danger` (destructive, brightens on hover).
- **size** — `sm` (catalog rows), `md` (default), `lg` (wizard footers).
- The Falu-oxide brand red is wayfinding only — never use it as a button fill. For a brand-tinted action, use a ghost button or a wayfinding link.
- Pass **kbd** to print a shortcut hint on the button (discoverable keyboard triage).
