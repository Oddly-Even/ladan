CREATE TABLE "source_document_tag" (
	"source_document_id" uuid NOT NULL,
	"key" text NOT NULL,
	"kind" text DEFAULT 'user' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "source_document_tag_source_document_id_key_pk" PRIMARY KEY("source_document_id","key")
);
--> statement-breakpoint
ALTER TABLE "source_document_tag" ADD CONSTRAINT "source_document_tag_source_document_id_source_document_id_fk" FOREIGN KEY ("source_document_id") REFERENCES "public"."source_document"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "source_document_tag_key_idx" ON "source_document_tag" USING btree ("key","source_document_id");--> statement-breakpoint
CREATE INDEX "source_document_metadata_gin" ON "source_document" USING gin ("metadata" jsonb_path_ops) WHERE metadata IS NOT NULL;