ALTER TABLE "crawl_run" ADD COLUMN "datasets_enqueued" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "crawl_run" ADD COLUMN "datasets_skipped" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "crawl_source" ADD COLUMN "index_linked_datasets" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "uploaded_file" ADD COLUMN "linked_from_url" text;