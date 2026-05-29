CREATE TABLE "api_key_data_source" (
	"api_key_id" uuid NOT NULL,
	"data_source_id" uuid NOT NULL,
	CONSTRAINT "api_key_data_source_api_key_id_data_source_id_pk" PRIMARY KEY("api_key_id","data_source_id")
);
--> statement-breakpoint
CREATE TABLE "data_source" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"collection_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"slug" text,
	"crawl_source_id" uuid,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "source_document" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"data_source_id" uuid NOT NULL,
	"collection_id" uuid NOT NULL,
	"kind" text DEFAULT 'push' NOT NULL,
	"external_id" text NOT NULL,
	"title" text,
	"uri" text,
	"mime_type" text DEFAULT 'text/plain' NOT NULL,
	"raw_text" text NOT NULL,
	"metadata" jsonb,
	"content_hash" "bytea" NOT NULL,
	"status" text DEFAULT 'ready' NOT NULL,
	"error" text,
	"embedding_model_id" uuid NOT NULL,
	"fetched_at" timestamp with time zone,
	"etag" text,
	"last_modified" text,
	"last_seen_crawl_run_id" uuid,
	"last_seen_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"indexed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "source_document_relation" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"parent_document_id" uuid NOT NULL,
	"child_document_id" uuid NOT NULL,
	"relation_type" text NOT NULL,
	"metadata" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "page" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "page_platform" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "source_page" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "chunk" DROP CONSTRAINT "chunk_source_xor_check";--> statement-breakpoint
ALTER TABLE "chunk" DROP CONSTRAINT "chunk_page_id_page_id_fk";
--> statement-breakpoint
ALTER TABLE "crawl_run_page" DROP CONSTRAINT "crawl_run_page_page_id_page_id_fk";
--> statement-breakpoint
DROP INDEX "chunk_page_model_chunk_no_uq";--> statement-breakpoint
DROP TABLE "page_platform" CASCADE;--> statement-breakpoint
DROP TABLE "source_page" CASCADE;--> statement-breakpoint
DROP TABLE "page" CASCADE;--> statement-breakpoint
ALTER TABLE "chunk" ADD COLUMN "source_document_id" uuid;--> statement-breakpoint
ALTER TABLE "crawl_run_page" ADD COLUMN "source_document_id" uuid;--> statement-breakpoint
ALTER TABLE "api_key_data_source" ADD CONSTRAINT "api_key_data_source_api_key_id_api_key_id_fk" FOREIGN KEY ("api_key_id") REFERENCES "public"."api_key"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_key_data_source" ADD CONSTRAINT "api_key_data_source_data_source_id_data_source_id_fk" FOREIGN KEY ("data_source_id") REFERENCES "public"."data_source"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_source" ADD CONSTRAINT "data_source_collection_id_collection_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."collection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_source" ADD CONSTRAINT "data_source_crawl_source_id_crawl_source_id_fk" FOREIGN KEY ("crawl_source_id") REFERENCES "public"."crawl_source"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_document" ADD CONSTRAINT "source_document_data_source_id_data_source_id_fk" FOREIGN KEY ("data_source_id") REFERENCES "public"."data_source"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_document" ADD CONSTRAINT "source_document_collection_id_collection_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."collection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_document" ADD CONSTRAINT "source_document_embedding_model_id_embedding_model_id_fk" FOREIGN KEY ("embedding_model_id") REFERENCES "public"."embedding_model"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_document_relation" ADD CONSTRAINT "source_document_relation_parent_document_id_source_document_id_fk" FOREIGN KEY ("parent_document_id") REFERENCES "public"."source_document"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_document_relation" ADD CONSTRAINT "source_document_relation_child_document_id_source_document_id_fk" FOREIGN KEY ("child_document_id") REFERENCES "public"."source_document"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "data_source_collection_slug_uq" ON "data_source" USING btree ("collection_id","slug") WHERE "data_source"."slug" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "data_source_crawl_source_uq" ON "data_source" USING btree ("collection_id","crawl_source_id") WHERE "data_source"."crawl_source_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "data_source_collection_idx" ON "data_source" USING btree ("collection_id");--> statement-breakpoint
CREATE INDEX "data_source_kind_idx" ON "data_source" USING btree ("kind");--> statement-breakpoint
CREATE UNIQUE INDEX "source_document_source_external_uq" ON "source_document" USING btree ("data_source_id","external_id");--> statement-breakpoint
CREATE INDEX "source_document_collection_status_idx" ON "source_document" USING btree ("collection_id","status");--> statement-breakpoint
CREATE INDEX "source_document_data_source_idx" ON "source_document" USING btree ("data_source_id");--> statement-breakpoint
CREATE INDEX "source_document_seen_run_idx" ON "source_document" USING btree ("data_source_id","last_seen_crawl_run_id");--> statement-breakpoint
CREATE UNIQUE INDEX "source_document_relation_uq" ON "source_document_relation" USING btree ("parent_document_id","child_document_id","relation_type");--> statement-breakpoint
CREATE INDEX "source_document_relation_parent_idx" ON "source_document_relation" USING btree ("parent_document_id");--> statement-breakpoint
CREATE INDEX "source_document_relation_child_idx" ON "source_document_relation" USING btree ("child_document_id");--> statement-breakpoint
CREATE INDEX "source_document_relation_type_idx" ON "source_document_relation" USING btree ("relation_type");--> statement-breakpoint
ALTER TABLE "chunk" ADD CONSTRAINT "chunk_source_document_id_source_document_id_fk" FOREIGN KEY ("source_document_id") REFERENCES "public"."source_document"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crawl_run_page" ADD CONSTRAINT "crawl_run_page_source_document_id_source_document_id_fk" FOREIGN KEY ("source_document_id") REFERENCES "public"."source_document"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "chunk_source_document_model_chunk_no_uq" ON "chunk" USING btree ("source_document_id","embedding_model_id","chunk_no");--> statement-breakpoint
ALTER TABLE "chunk" DROP COLUMN "page_id";--> statement-breakpoint
ALTER TABLE "crawl_run_page" DROP COLUMN "page_id";--> statement-breakpoint
DELETE FROM "chunk" WHERE "uploaded_file_id" IS NULL AND "source_document_id" IS NULL;--> statement-breakpoint
ALTER TABLE "chunk" ADD CONSTRAINT "chunk_source_xor_check" CHECK ((CASE WHEN "chunk"."uploaded_file_id" IS NOT NULL THEN 1 ELSE 0 END
         + CASE WHEN "chunk"."source_document_id" IS NOT NULL THEN 1 ELSE 0 END) = 1);
