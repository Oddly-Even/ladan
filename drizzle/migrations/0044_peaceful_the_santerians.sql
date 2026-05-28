CREATE TABLE "embedding_cache" (
	"model_key" integer NOT NULL,
	"content_hash" "bytea" NOT NULL,
	"embedding" real[] NOT NULL,
	"dim" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "embedding_cache_model_key_content_hash_pk" PRIMARY KEY("model_key","content_hash")
);
--> statement-breakpoint
ALTER TABLE "embedding_model" ADD COLUMN "seq" bigserial NOT NULL;--> statement-breakpoint
ALTER TABLE "page" ADD COLUMN "type" text;--> statement-breakpoint
UPDATE "page" SET "type" = CASE
	WHEN "metadata" ->> 'provider' = 'open_eplatform' THEN 'e_service'
	WHEN "mime_type" = 'text/html' THEN 'web_page'
	ELSE 'file'
END WHERE "type" IS NULL;--> statement-breakpoint
ALTER TABLE "page" ALTER COLUMN "type" SET NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "embedding_model_seq_uq" ON "embedding_model" USING btree ("seq");--> statement-breakpoint
CREATE INDEX "page_type_idx" ON "page" USING btree ("type");