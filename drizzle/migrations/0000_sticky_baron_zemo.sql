CREATE TABLE "chunk" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"page_id" uuid NOT NULL,
	"chunk_no" integer NOT NULL,
	"text" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "collection" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"embedding_model_id" uuid NOT NULL,
	"mcp_token_hash" text NOT NULL,
	"mcp_token_preview" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "collection_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "collection_source" (
	"collection_id" uuid NOT NULL,
	"crawl_source_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "collection_source_collection_id_crawl_source_id_pk" PRIMARY KEY("collection_id","crawl_source_id")
);
--> statement-breakpoint
CREATE TABLE "crawl_run" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"crawl_source_id" uuid NOT NULL,
	"status" text NOT NULL,
	"pages_count" integer DEFAULT 0 NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"termination_reason" text,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "crawl_source" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"url" text NOT NULL,
	"crawl_type" text NOT NULL,
	"depth" integer NOT NULL,
	"http_auth_user" text,
	"http_auth_pass_encrypted" "bytea",
	"update_interval_minutes" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "embedding_model" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"provider_credential_id" uuid NOT NULL,
	"model_name" text NOT NULL,
	"dim" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "page" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"url" text NOT NULL,
	"content_hash" "bytea" NOT NULL,
	"title" text,
	"raw_text" text NOT NULL,
	"fetched_at" timestamp with time zone NOT NULL,
	"source_crawl_source_id" uuid NOT NULL,
	CONSTRAINT "page_url_unique" UNIQUE("url")
);
--> statement-breakpoint
CREATE TABLE "provider_credential" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"label" text NOT NULL,
	"base_url" text,
	"api_key_encrypted" "bytea" NOT NULL,
	"api_key_preview" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "chunk" ADD CONSTRAINT "chunk_page_id_page_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."page"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection" ADD CONSTRAINT "collection_embedding_model_id_embedding_model_id_fk" FOREIGN KEY ("embedding_model_id") REFERENCES "public"."embedding_model"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_source" ADD CONSTRAINT "collection_source_collection_id_collection_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."collection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_source" ADD CONSTRAINT "collection_source_crawl_source_id_crawl_source_id_fk" FOREIGN KEY ("crawl_source_id") REFERENCES "public"."crawl_source"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crawl_run" ADD CONSTRAINT "crawl_run_crawl_source_id_crawl_source_id_fk" FOREIGN KEY ("crawl_source_id") REFERENCES "public"."crawl_source"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "embedding_model" ADD CONSTRAINT "embedding_model_provider_credential_id_provider_credential_id_fk" FOREIGN KEY ("provider_credential_id") REFERENCES "public"."provider_credential"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page" ADD CONSTRAINT "page_source_crawl_source_id_crawl_source_id_fk" FOREIGN KEY ("source_crawl_source_id") REFERENCES "public"."crawl_source"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "chunk_page_chunk_no_uq" ON "chunk" USING btree ("page_id","chunk_no");--> statement-breakpoint
CREATE UNIQUE INDEX "embedding_model_provider_model_uq" ON "embedding_model" USING btree ("provider_credential_id","model_name");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_credential_kind_label_uq" ON "provider_credential" USING btree ("kind","label");