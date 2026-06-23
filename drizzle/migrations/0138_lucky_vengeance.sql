DROP INDEX "resource_tag_resource_key_uq";--> statement-breakpoint
ALTER TABLE "resource_tag" ADD COLUMN "scope" text DEFAULT 'content' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "resource_tag_resource_key_uq" ON "resource_tag" USING btree ("resource_type","resource_id","key","scope");--> statement-breakpoint
-- Backfill: the old `dept:` key-prefix convention becomes scope='domain' with a
-- clean (prefix-stripped) key. Keep the ABAC binding references in sync.
UPDATE "resource_tag" SET "scope" = 'domain', "key" = substring("key" from 6) WHERE "key" LIKE 'dept:%';--> statement-breakpoint
UPDATE "api_key_user_binding" SET "tag_key" = substring("tag_key" from 6) WHERE "tag_key" LIKE 'dept:%';