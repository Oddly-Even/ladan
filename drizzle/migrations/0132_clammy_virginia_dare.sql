ALTER TABLE "data_source" ADD COLUMN "authority_tier" text DEFAULT 'general_web' NOT NULL;--> statement-breakpoint
ALTER TABLE "source_document" ADD COLUMN "authority_tier" text DEFAULT 'general_web' NOT NULL;--> statement-breakpoint
CREATE INDEX "source_document_authority_tier_idx" ON "source_document" USING btree ("collection_id","authority_tier");--> statement-breakpoint
-- Backfill: operator-authored curated content starts at the lowest tier
-- (user_generated) until explicitly elevated; everything else takes the
-- general_web default already applied by the ADD COLUMN above.
UPDATE "data_source" SET "authority_tier" = 'user_generated' WHERE "kind" = 'curated';--> statement-breakpoint
UPDATE "source_document" SET "authority_tier" = 'user_generated' WHERE "kind" = 'curated';