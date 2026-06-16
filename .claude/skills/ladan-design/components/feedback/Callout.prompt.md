Inline callout box. `danger` frames privileged toggles and irreversible context; `info` explains a precondition.

```jsx
<Callout variant="danger" icon={<ShieldIcon />} lead="Administrativ behörighet">
  En management-nyckel är en root-behörighet över hela installationen.
</Callout>

<Callout variant="info" lead="Kräver OAuth">
  Slutanvändaråtkomst aktiveras först när åtkomsten backar en OAuth-endpoint.
</Callout>
```

- Wrap privileged (admin) toggles in a `danger` Callout; turning one **on** requires a Confirm.
