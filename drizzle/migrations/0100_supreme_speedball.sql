ALTER TABLE "query_signal" ADD COLUMN "retrieved" jsonb;--> statement-breakpoint
ALTER TABLE "source_document" ADD COLUMN "pii_counts" jsonb;--> statement-breakpoint
ALTER TABLE "source_document" ADD COLUMN "pii_scanned_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "source_document_pii_idx" ON "source_document" USING btree ("collection_id") WHERE pii_counts IS NOT NULL AND pii_counts <> '{}'::jsonb;