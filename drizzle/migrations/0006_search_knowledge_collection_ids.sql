-- Migrate `search_knowledge` tool config from single `collectionId` to
-- `collectionIds` array. The tool kind grows from "search this one
-- Collection" to "search across N collections that share an embedding
-- model" (see SearchKnowledgeConfigSchema for the new shape).
--
-- Idempotent: rows already on the new shape are skipped via the
-- `NOT (config ? 'collectionIds')` guard.
UPDATE "mcp_server_tool"
SET "config" = jsonb_build_object(
  'collectionIds',
  jsonb_build_array("config" ->> 'collectionId')
)
WHERE "tool_kind" = 'search_knowledge'
  AND "config" ? 'collectionId'
  AND NOT ("config" ? 'collectionIds');
