ALTER TABLE "crawl_run" ADD COLUMN "files_new" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "crawl_run" ADD COLUMN "files_updated" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "crawl_run" ADD COLUMN "files_unchanged" integer DEFAULT 0 NOT NULL;