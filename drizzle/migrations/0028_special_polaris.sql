DROP INDEX "chunk_page_chunk_no_uq";--> statement-breakpoint
DROP INDEX "chunk_uploaded_file_chunk_no_uq";--> statement-breakpoint
ALTER TABLE "chunk" ADD COLUMN "embedding_model_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "chunk" ADD CONSTRAINT "chunk_embedding_model_id_embedding_model_id_fk" FOREIGN KEY ("embedding_model_id") REFERENCES "public"."embedding_model"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "chunk_page_model_chunk_no_uq" ON "chunk" USING btree ("page_id","embedding_model_id","chunk_no");--> statement-breakpoint
CREATE UNIQUE INDEX "chunk_uploaded_file_model_chunk_no_uq" ON "chunk" USING btree ("uploaded_file_id","embedding_model_id","chunk_no");