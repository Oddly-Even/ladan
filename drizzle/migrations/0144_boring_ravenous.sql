ALTER TABLE "service" ADD COLUMN "capability_scope" jsonb DEFAULT '["knowledge"]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "service_channel" ADD COLUMN "mode" text DEFAULT 'direct_mcp' NOT NULL;--> statement-breakpoint
UPDATE "service_channel" AS sc
SET "mode" = 'managed_integration'
WHERE EXISTS (
	SELECT 1 FROM "grant_target_binding" AS gtb WHERE gtb."api_key_id" = sc."api_key_id"
);--> statement-breakpoint
UPDATE "service_channel" AS sc
SET "mode" = 'completion_chat'
WHERE EXISTS (
	SELECT 1 FROM "completion_endpoint" AS ce WHERE ce."grant_id" = sc."api_key_id"
);
