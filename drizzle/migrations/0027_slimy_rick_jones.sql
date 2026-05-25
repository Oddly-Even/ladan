ALTER TABLE "crawl_source" ADD COLUMN "index_linked_files" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "page" ADD COLUMN "mime_type" text DEFAULT 'text/html' NOT NULL;--> statement-breakpoint
ALTER TABLE "page" ADD COLUMN "linked_from_url" text;--> statement-breakpoint
ALTER TABLE "page" ADD COLUMN "linked_from_title" text;