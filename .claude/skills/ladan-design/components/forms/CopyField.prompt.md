Boxed monospace value with a copy button — endpoint URLs, server slugs, IDs, and one-time tokens.

```jsx
<CopyField label="MCP-ENDPOINT" value="https://ladan.kommun.se/mcp/bygglov" onCopy={copy} />
```

- On copy, swap the button to a check for ~1.2s and announce "Kopierat" via `aria-live`.
- **One-time secrets** (bearer tokens): show the full value only immediately after creation; afterwards render a masked value + `<your-bearer-token>` placeholder, with "Rotera" as the path to a fresh token — never re-reveal the old one.
