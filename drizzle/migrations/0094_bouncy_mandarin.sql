ALTER TABLE "mcp_server_tool" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "mcp_server_tool" CASCADE;--> statement-breakpoint
ALTER TABLE "collection" ADD COLUMN "provisioned_grant_id" uuid;--> statement-breakpoint
ALTER TABLE "collection" ADD CONSTRAINT "collection_provisioned_grant_id_api_key_id_fk" FOREIGN KEY ("provisioned_grant_id") REFERENCES "public"."api_key"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- Backfill: the provisioned-collection grant pointer is the old hidden key id.
UPDATE "collection" SET "provisioned_grant_id" = "mcp_api_key_id";--> statement-breakpoint
-- Freeform endpoints no longer exist; remove any leftover rows before the
-- shape is constrained (their tool rows were dropped with mcp_server_tool).
DELETE FROM "mcp_server" WHERE "kind" = 'template' AND "template_id" IS NULL;--> statement-breakpoint
ALTER TABLE "mcp_server" ADD CONSTRAINT "mcp_server_template_requires_template_id" CHECK ("mcp_server"."kind" <> 'template' OR "mcp_server"."template_id" IS NOT NULL);