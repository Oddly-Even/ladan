ALTER TABLE "source_document" ADD COLUMN "path" text[];--> statement-breakpoint
ALTER TABLE "source_document" ADD COLUMN "path_text" text;--> statement-breakpoint
ALTER TABLE "source_document" ADD COLUMN "index_hash" "bytea";--> statement-breakpoint
CREATE INDEX "source_document_path_prefix_idx" ON "source_document" USING btree ("data_source_id","path_text" text_pattern_ops);