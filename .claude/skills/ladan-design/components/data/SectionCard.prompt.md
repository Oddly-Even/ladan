The default content container — bordered surface card, 13px radius, soft card shadow.

```jsx
<SectionCard
  title="Anslutning"
  icon={<PlugIcon className="lead" />}
  action={<Button size="sm">Koppla om</Button>}
>
  <CopyField label="MCP-endpoint" value="https://…/mcp/bygglov" />
</SectionCard>
```

- Use for dashboard panels and detail-page sections. For KPI tiles use `KpiCard`; for tabular data use the DataTable classes.
