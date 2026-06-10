ALTER TABLE "api_key" ADD COLUMN "surfaces" jsonb DEFAULT '["mcp","rest"]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "api_key" ADD CONSTRAINT "api_key_surfaces_nonempty" CHECK (jsonb_array_length("api_key"."surfaces") > 0);--> statement-breakpoint
-- Backfill: derive each grant's surfaces from the legacy authority flags.
--   provisioning            → ["provisioning"] (exclusive)
--   restricted, no servers  → the key was REST- or provisioning-only; map by api_access
--   otherwise               → MCP (+ REST when api_access)
UPDATE "api_key" SET "surfaces" =
  CASE
    WHEN "provisioning" THEN '["provisioning"]'::jsonb
    WHEN "scope_kind" = 'restricted'
         AND NOT EXISTS (SELECT 1 FROM "api_key_mcp_server" j WHERE j."api_key_id" = "api_key"."id")
      THEN CASE WHEN "api_access" THEN '["rest"]'::jsonb ELSE '["mcp"]'::jsonb END
    WHEN "api_access" THEN '["mcp","rest"]'::jsonb
    ELSE '["mcp"]'::jsonb
  END;--> statement-breakpoint
-- Backfill: keys that were deliberately scoped to a management / openwebui-models
-- endpoint keep that access via the explicit-only capability once the server
-- axis is dropped. A NULL scope means "all implicit" — expand it to the full
-- implicit list before appending, so the key keeps its retrieval reach.
UPDATE "api_key" k SET "capability_scope" =
  COALESCE(k."capability_scope",
           '["knowledge","deep_retrieve","overview","deep_research","file_workbench","ingest","feeds","eservices"]'::jsonb)
  || '["management"]'::jsonb
WHERE EXISTS (
        SELECT 1 FROM "api_key_mcp_server" j
        JOIN "mcp_server" s ON s."id" = j."mcp_server_id"
        WHERE j."api_key_id" = k."id" AND s."template_id" = 'management')
  AND NOT (COALESCE(k."capability_scope", '[]'::jsonb) ? 'management');--> statement-breakpoint
UPDATE "api_key" k SET "capability_scope" =
  COALESCE(k."capability_scope",
           '["knowledge","deep_retrieve","overview","deep_research","file_workbench","ingest","feeds","eservices"]'::jsonb)
  || '["openwebui_admin"]'::jsonb
WHERE EXISTS (
        SELECT 1 FROM "api_key_mcp_server" j
        JOIN "mcp_server" s ON s."id" = j."mcp_server_id"
        WHERE j."api_key_id" = k."id" AND s."template_id" = 'openwebui-models')
  AND NOT (COALESCE(k."capability_scope", '[]'::jsonb) ? 'openwebui_admin');
