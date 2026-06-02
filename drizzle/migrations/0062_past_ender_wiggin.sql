CREATE TABLE "file_asset" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"uploaded_file_id" uuid NOT NULL,
	"content_hash" "bytea" NOT NULL,
	"mime_type" text NOT NULL,
	"storage_key" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"source_ref" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "file_asset" ADD CONSTRAINT "file_asset_uploaded_file_id_uploaded_file_id_fk" FOREIGN KEY ("uploaded_file_id") REFERENCES "public"."uploaded_file"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "file_asset_file_hash_uq" ON "file_asset" USING btree ("uploaded_file_id","content_hash");--> statement-breakpoint
CREATE INDEX "file_asset_uploaded_file_idx" ON "file_asset" USING btree ("uploaded_file_id");