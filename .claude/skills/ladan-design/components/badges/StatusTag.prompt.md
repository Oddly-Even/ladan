The single status indicator for the whole console — pure presentational mapping from a status enum to a token + dot. No per-screen color logic; if a new status appears, extend the enum.

```jsx
<StatusTag status="positive">Aktiv</StatusTag>
<StatusTag status="warning">Kräver åtgärd</StatusTag>
<StatusTag status="negative">2 misslyckade</StatusTag>
<StatusTag status="neutral">Pausad</StatusTag>

{/* quiet inline form inside a table cell */}
<StatusTag status="positive" display="inline">Aktiv</StatusTag>
```

- `status`: `positive` (success), `warning`, `negative` (danger), `neutral` (off), `done`.
- `display="inline"` gives the dot+label used in DataTable rows; default `pill` is the standalone status tag.
