ALTER TABLE "source_document" ADD COLUMN "published_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "source_document" ADD COLUMN "modified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "source_document" ADD COLUMN "date_sources" jsonb;