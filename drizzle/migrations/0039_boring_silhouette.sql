ALTER TABLE "crawl_source" ADD COLUMN "sitemap_state" jsonb;--> statement-breakpoint
ALTER TABLE "crawl_source" DROP COLUMN "sitemap_hash";--> statement-breakpoint
ALTER TABLE "crawl_source" DROP COLUMN "sitemap_url_count";