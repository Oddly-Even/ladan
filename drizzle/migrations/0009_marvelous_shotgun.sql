CREATE TABLE "uploaded_file" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"collection_id" uuid NOT NULL,
	"name" text NOT NULL,
	"mime_type" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"status" text NOT NULL,
	"error" text,
	"embedding_model_id" uuid NOT NULL,
	"page_count" integer,
	"storage_key" text NOT NULL,
	"extracted_markdown" text,
	"content_hash" "bytea",
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "chunk" ALTER COLUMN "page_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "chunk" ADD COLUMN "uploaded_file_id" uuid;--> statement-breakpoint
ALTER TABLE "chunk" ADD COLUMN "page_range" text;--> statement-breakpoint
ALTER TABLE "chunk" ADD COLUMN "section" text;--> statement-breakpoint
ALTER TABLE "uploaded_file" ADD CONSTRAINT "uploaded_file_collection_id_collection_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."collection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "uploaded_file" ADD CONSTRAINT "uploaded_file_embedding_model_id_embedding_model_id_fk" FOREIGN KEY ("embedding_model_id") REFERENCES "public"."embedding_model"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chunk" ADD CONSTRAINT "chunk_uploaded_file_id_uploaded_file_id_fk" FOREIGN KEY ("uploaded_file_id") REFERENCES "public"."uploaded_file"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "chunk_uploaded_file_chunk_no_uq" ON "chunk" USING btree ("uploaded_file_id","chunk_no");--> statement-breakpoint
ALTER TABLE "chunk" ADD CONSTRAINT "chunk_source_xor_check" CHECK (("chunk"."page_id" IS NOT NULL) <> ("chunk"."uploaded_file_id" IS NOT NULL));