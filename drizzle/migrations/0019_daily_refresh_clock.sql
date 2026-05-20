-- Add next_refresh_at as nullable first so we can backfill existing rows,
-- then promote to NOT NULL. Backfill scatters existing sources across the
-- first 30 minutes after deploy so the first sweep tick doesn't enqueue
-- everything at once.
ALTER TABLE "crawl_source" ADD COLUMN "next_refresh_at" timestamp with time zone;--> statement-breakpoint
UPDATE "crawl_source" SET "next_refresh_at" = NOW() + (random() * interval '30 minutes');--> statement-breakpoint
ALTER TABLE "crawl_source" ALTER COLUMN "next_refresh_at" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "page" ADD COLUMN "etag" text;--> statement-breakpoint
ALTER TABLE "page" ADD COLUMN "last_modified" text;--> statement-breakpoint
CREATE INDEX "crawl_source_next_refresh_at_idx" ON "crawl_source" USING btree ("next_refresh_at");--> statement-breakpoint
ALTER TABLE "crawl_source" DROP COLUMN "update_interval_minutes";
