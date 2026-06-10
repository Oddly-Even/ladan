ALTER TABLE "source_document" ADD COLUMN "path" text[];--> statement-breakpoint
ALTER TABLE "source_document" ADD COLUMN "path_text" text;--> statement-breakpoint
ALTER TABLE "source_document" ADD COLUMN "index_hash" "bytea";--> statement-breakpoint
ALTER TABLE "staged_file" ADD COLUMN "minted_by_api_key_id" uuid;--> statement-breakpoint
ALTER TABLE "uploaded_file" ADD COLUMN "external_id" text;--> statement-breakpoint
ALTER TABLE "staged_file" ADD CONSTRAINT "staged_file_minted_by_api_key_id_api_key_id_fk" FOREIGN KEY ("minted_by_api_key_id") REFERENCES "public"."api_key"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "source_document_path_prefix_idx" ON "source_document" USING btree ("data_source_id","path_text" text_pattern_ops);--> statement-breakpoint
CREATE UNIQUE INDEX "uploaded_file_source_external_uq" ON "uploaded_file" USING btree ("data_source_id","external_id") WHERE "uploaded_file"."external_id" IS NOT NULL;