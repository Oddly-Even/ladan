Warning banner for the dashboard "Åtgärd" row — surfaces things that need attention with shortcut chips.

```jsx
<Alert
  title="3 datakällor kräver åtgärd"
  chips={
    <>
      <span className="acard">
        Bygglov <b>2</b>
      </span>
      <span className="acard">
        Avfall <b>1</b>
      </span>
    </>
  }
  action={<a className="alert__link">Visa alla →</a>}
/>
```

- Only render when actionable items exist; dismissable per session. Each chip is a shortcut to that space's datakällor with the relevant filter applied.
