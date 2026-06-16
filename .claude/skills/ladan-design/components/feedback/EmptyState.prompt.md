Guided empty state. **Empty, no-results, and error are three distinct states** and must never be confused — never render a bare "—"/"0" as a stand-in.

```jsx
{
  /* no data yet → show why + the primary next action */
}
<EmptyState
  icon={<FlaskIcon />}
  title="Inga körningar än"
  description="Kör en utvärdering för att mäta P@1, MRR, nDCG och AI-domare."
  action={<Button variant="primary">Kör utvärdering</Button>}
  note="Kräver att facit är komplett."
/>;

{
  /* filter returned nothing */
}
<EmptyState
  title="Inga träffar"
  description="Inget matchar dina filter."
  action={<Button>Rensa filter</Button>}
/>;

{
  /* load failed */
}
<EmptyState title="Kunde inte laddas" action={<Button>Försök igen</Button>} />;
```
