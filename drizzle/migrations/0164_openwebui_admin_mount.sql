-- The per-connection `openwebui-models` template servers are replaced by the
-- derived OpenWebUI-admin surface at /mcp/openwebui-admin/{connectionId}
-- (src/lib/mcp/openwebui-admin.ts) — the connection row itself is the config,
-- so the endpoint rows are dead weight. Grants keep working: access was never
-- per-endpoint, and the explicit-only `openwebui_admin` capability still
-- gates the ops on the derived surface.
DELETE FROM "mcp_server" WHERE "template_id" = 'openwebui-models';
