-- Universal endpoints are removed: every mcp_server row is template-backed with
-- explicit collection parameters. Existing universal rows are deleted (pre-prod;
-- grants carry no server axis, so nothing references them) and every collection
-- gets a paired `knowledge` endpoint backfilled instead. Collections whose
-- backfill slug ('kb-' || slug) collides with an existing server are skipped
-- (ON CONFLICT DO NOTHING) and stay unpaired until lazily re-ensured at runtime.
DELETE FROM "mcp_server" WHERE "kind" = 'universal';--> statement-breakpoint
UPDATE "mcp_server" SET "parameter_values" = '{}'::jsonb WHERE "parameter_values" IS NULL;--> statement-breakpoint
ALTER TABLE "mcp_server" DROP CONSTRAINT "mcp_server_template_requires_template_id";--> statement-breakpoint
ALTER TABLE "mcp_server" DROP CONSTRAINT "mcp_server_embedding_model_id_embedding_model_id_fk";
--> statement-breakpoint
DROP INDEX "mcp_server_universal_uq";--> statement-breakpoint
ALTER TABLE "mcp_server" ALTER COLUMN "template_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "mcp_server" ALTER COLUMN "parameter_values" SET DEFAULT '{}'::jsonb;--> statement-breakpoint
ALTER TABLE "mcp_server" ALTER COLUMN "parameter_values" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "collection" ADD COLUMN "paired_mcp_server_id" uuid;--> statement-breakpoint
ALTER TABLE "collection" ADD CONSTRAINT "collection_paired_mcp_server_id_mcp_server_id_fk" FOREIGN KEY ("paired_mcp_server_id") REFERENCES "public"."mcp_server"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_server" DROP COLUMN "kind";--> statement-breakpoint
ALTER TABLE "mcp_server" DROP COLUMN "embedding_model_id";--> statement-breakpoint
-- Backfill: one paired knowledge endpoint per collection, mirroring
-- ensurePairedKnowledgeEndpoint (search + durable URL ingest parameterValues +
-- the template's system resource tag, externally_managed inherited from the
-- collection).
WITH ins AS (
  INSERT INTO "mcp_server" ("slug", "name", "auth_mode", "template_id", "parameter_values", "externally_managed")
  SELECT 'kb-' || c."slug", c."name", 'api_key', 'knowledge',
         jsonb_build_object('collections', jsonb_build_array(c."slug"), 'enable_file_ingest', true), c."externally_managed"
  FROM "collection" c
  ON CONFLICT ("slug") DO NOTHING
  RETURNING "id", "slug"
),
paired AS (
  UPDATE "collection" c SET "paired_mcp_server_id" = ins."id"
  FROM ins WHERE ins."slug" = 'kb-' || c."slug"
  RETURNING ins."id" AS server_id
)
INSERT INTO "resource_tag" ("resource_type", "resource_id", "key", "label", "kind")
SELECT 'mcp_server', server_id, 'template:knowledge', 'Knowledge search', 'system' FROM paired;
