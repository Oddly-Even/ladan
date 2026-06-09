ALTER TABLE "source_document" ALTER COLUMN "status" SET DEFAULT 'pending';--> statement-breakpoint
ALTER TABLE "data_source" ADD COLUMN "paused" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "uploaded_file" ADD COLUMN "data_source_id" uuid;--> statement-breakpoint
ALTER TABLE "uploaded_file" ADD CONSTRAINT "uploaded_file_data_source_id_data_source_id_fk" FOREIGN KEY ("data_source_id") REFERENCES "public"."data_source"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "source_document_pending_idx" ON "source_document" USING btree ("data_source_id","created_at") WHERE status = 'pending';--> statement-breakpoint
CREATE INDEX "uploaded_file_data_source_idx" ON "uploaded_file" USING btree ("data_source_id");--> statement-breakpoint
ALTER TABLE "uploaded_file" ADD CONSTRAINT "uploaded_file_data_source_requires_collection" CHECK ("uploaded_file"."data_source_id" IS NULL OR "uploaded_file"."collection_id" IS NOT NULL);